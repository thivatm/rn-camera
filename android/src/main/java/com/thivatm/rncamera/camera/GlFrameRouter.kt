package com.thivatm.rncamera.camera

import android.graphics.SurfaceTexture
import android.opengl.EGL14
import android.opengl.EGLConfig
import android.opengl.EGLContext
import android.opengl.EGLDisplay
import android.opengl.EGLExt
import android.opengl.EGLSurface
import android.opengl.GLES11Ext
import android.opengl.GLES20
import android.os.Handler
import android.os.HandlerThread
import android.util.Log
import android.util.Size
import android.view.Surface
import androidx.camera.core.SurfaceOutput
import androidx.camera.core.SurfaceProcessor
import androidx.camera.core.SurfaceRequest
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executor
import java.util.concurrent.TimeUnit

/**
 * Routes one camera stream to the preview and, while recording, to the video
 * encoder's input Surface, with OpenGL ES 2. Installed as a CameraX
 * `CameraEffect` on the Preview use case (public API), so recording needs no
 * second stream and no rebind: starting a recording only adds an output here.
 *
 * Everything GL runs on its own thread. [executor] is that thread; CameraX
 * calls [onInputSurface] / [onOutputSurface] on it.
 */
class GlFrameRouter : SurfaceProcessor {
  private val thread = HandlerThread("rn-camera-gl").apply { start() }
  private val handler = Handler(thread.looper)
  val executor = Executor { if (!handler.post(it)) Log.w(TAG, "GL thread gone; task dropped") }

  // GL thread only.
  private var gl: Gl? = null
  private var input: Input? = null
  private var preview: Target? = null
  private var encoder: Target? = null
  private var encoderRequest: ((width: Int, height: Int, realtime: Boolean) -> Unit)? = null
  /** Added to camera timestamps to put encoder frames on the `System.nanoTime` clock. */
  private var encoderClockOffsetNs = 0L
  private var released = false
  private val texMatrix = FloatArray(16)
  private val outMatrix = FloatArray(16)

  private class Input(val texture: Int, val surfaceTexture: SurfaceTexture, val surface: Surface, val size: Size)

  private class Target(val egl: EGLSurface, val width: Int, val height: Int, val output: SurfaceOutput?)

  override fun onInputSurface(request: SurfaceRequest) {
    if (released) {
      request.willNotProvideSurface()
      return
    }
    val gl = gl ?: Gl().also { gl = it }
    val texture = gl.createOesTexture()
    val size = request.resolution
    val surfaceTexture = SurfaceTexture(texture).apply {
      setDefaultBufferSize(size.width, size.height)
      setOnFrameAvailableListener({ drawFrame() }, handler)
    }
    val surface = Surface(surfaceTexture)
    val next = Input(texture, surfaceTexture, surface, size)
    input = next
    request.provideSurface(surface, executor) {
      if (input === next) input = null
      surfaceTexture.release()
      surface.release()
      this.gl?.deleteTexture(texture)
    }
  }

  override fun onOutputSurface(output: SurfaceOutput) {
    if (released) return output.close()
    val gl = gl ?: Gl().also { gl = it }
    val surface = output.getSurface(executor) {
      preview?.takeIf { it.output === output }?.let {
        this.gl?.destroySurface(it.egl)
        preview = null
      }
      output.close()
    }
    preview?.let { gl.destroySurface(it.egl) }
    preview = Target(gl.createWindowSurface(surface), output.size.width, output.size.height, output)
  }

  /**
   * Asks for the encoder's size. [onReady] runs on the GL thread at the next
   * frame with the camera stream's size; then pass the encoder's input Surface
   * to [setEncoderSurface]. Encoder frames are timed on the `System.nanoTime`
   * clock (so `realtime` is always `false`), whatever clock the camera uses.
   */
  fun requestEncoder(onReady: (width: Int, height: Int, realtime: Boolean) -> Unit) {
    handler.post { encoderRequest = onReady }
  }

  fun setEncoderSurface(surface: Surface, width: Int, height: Int) {
    handler.post {
      val gl = gl ?: return@post
      encoder?.let { gl.destroySurface(it.egl) }
      encoder = try {
        Target(gl.createWindowSurface(surface), width, height, null)
      } catch (e: RuntimeException) {
        Log.e(TAG, "Could not draw into the encoder Surface", e)
        null
      }
    }
  }

  /** Stops drawing into the encoder. Returns once the GL thread let go of its Surface. */
  fun clearEncoder() {
    val done = CountDownLatch(1)
    val posted = handler.post {
      encoderRequest = null
      encoder?.let { gl?.destroySurface(it.egl) }
      encoder = null
      done.countDown()
    }
    if (posted) done.await(RELEASE_TIMEOUT_MS, TimeUnit.MILLISECONDS)
  }

  /** Frees GL and stops the thread. CameraX closes its surfaces on its own. */
  fun release() {
    handler.post {
      released = true
      preview?.let { gl?.destroySurface(it.egl) }
      encoder?.let { gl?.destroySurface(it.egl) }
      preview = null
      encoder = null
      encoderRequest = null
      input?.let {
        it.surfaceTexture.release()
        it.surface.release()
      }
      input = null
      gl?.release()
      gl = null
      thread.quitSafely()
    }
  }

  private fun drawFrame() {
    val gl = gl ?: return
    val input = input ?: return
    try {
      gl.makeCurrent(null)
      input.surfaceTexture.updateTexImage()
    } catch (e: RuntimeException) {
      Log.w(TAG, "Dropped a camera frame", e)
      return
    }
    input.surfaceTexture.getTransformMatrix(texMatrix)
    val timestampNs = input.surfaceTexture.timestamp

    encoderRequest?.let { onReady ->
      encoderRequest = null
      // Camera timestamps may be boot time, monotonic, or (on some HALs and
      // emulators) neither. Pin this frame to now; later frames keep the
      // camera's spacing. The error is this frame's latency, a few ms.
      encoderClockOffsetNs = System.nanoTime() - timestampNs
      onReady(input.size.width, input.size.height, false)
    }

    preview?.let { target ->
      target.output?.updateTransformMatrix(outMatrix, texMatrix)
      if (!gl.draw(target, input.texture, outMatrix, null)) {
        gl.destroySurface(target.egl)
        preview = null
      }
    }
    // Unrotated, as the camera delivers it: the Recording File carries the
    // rotation (fixed when recording starts).
    encoder?.let { target ->
      if (!gl.draw(target, input.texture, texMatrix, timestampNs + encoderClockOffsetNs)) {
        gl.destroySurface(target.egl)
        encoder = null
      }
    }
  }

  /** EGL context, a 1x1 pbuffer to make it current without a target, and the OES program. */
  private class Gl {
    private val display: EGLDisplay = EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY)
    private val config: EGLConfig
    private val context: EGLContext
    private val pbuffer: EGLSurface
    private val program: Int
    private val aPosition: Int
    private val aTexCoord: Int
    private val uTexMatrix: Int
    private val quad: FloatBuffer = floatBuffer(-1f, -1f, 1f, -1f, -1f, 1f, 1f, 1f)
    private val texCoords: FloatBuffer = floatBuffer(0f, 0f, 1f, 0f, 0f, 1f, 1f, 1f)

    init {
      val version = IntArray(2)
      check(EGL14.eglInitialize(display, version, 0, version, 1)) { "eglInitialize failed" }
      val configs = arrayOfNulls<EGLConfig>(1)
      val count = IntArray(1)
      val attribs = intArrayOf(
        EGL14.EGL_RED_SIZE, 8, EGL14.EGL_GREEN_SIZE, 8, EGL14.EGL_BLUE_SIZE, 8, EGL14.EGL_ALPHA_SIZE, 8,
        EGL14.EGL_RENDERABLE_TYPE, EGL14.EGL_OPENGL_ES2_BIT,
        EGL14.EGL_SURFACE_TYPE, EGL14.EGL_WINDOW_BIT or EGL14.EGL_PBUFFER_BIT,
        EGL_RECORDABLE_ANDROID, 1,
        EGL14.EGL_NONE,
      )
      check(EGL14.eglChooseConfig(display, attribs, 0, configs, 0, 1, count, 0) && count[0] > 0) {
        "No recordable EGL config"
      }
      config = configs[0]!!
      context = EGL14.eglCreateContext(
        display, config, EGL14.EGL_NO_CONTEXT,
        intArrayOf(EGL14.EGL_CONTEXT_CLIENT_VERSION, 2, EGL14.EGL_NONE), 0,
      )
      check(context != EGL14.EGL_NO_CONTEXT) { "eglCreateContext failed" }
      pbuffer = EGL14.eglCreatePbufferSurface(
        display, config, intArrayOf(EGL14.EGL_WIDTH, 1, EGL14.EGL_HEIGHT, 1, EGL14.EGL_NONE), 0,
      )
      makeCurrent(null)
      program = linkProgram(VERTEX_SHADER, FRAGMENT_SHADER)
      aPosition = GLES20.glGetAttribLocation(program, "aPosition")
      aTexCoord = GLES20.glGetAttribLocation(program, "aTexCoord")
      uTexMatrix = GLES20.glGetUniformLocation(program, "uTexMatrix")
    }

    fun makeCurrent(surface: EGLSurface?) {
      val target = surface ?: pbuffer
      check(EGL14.eglMakeCurrent(display, target, target, context)) { "eglMakeCurrent failed" }
    }

    fun createWindowSurface(surface: Surface): EGLSurface {
      val egl = EGL14.eglCreateWindowSurface(display, config, surface, intArrayOf(EGL14.EGL_NONE), 0)
      check(egl != null && egl != EGL14.EGL_NO_SURFACE) { "eglCreateWindowSurface failed" }
      return egl
    }

    fun destroySurface(surface: EGLSurface) {
      makeCurrent(null)
      EGL14.eglDestroySurface(display, surface)
    }

    fun createOesTexture(): Int {
      makeCurrent(null)
      val ids = IntArray(1)
      GLES20.glGenTextures(1, ids, 0)
      GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, ids[0])
      GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR)
      GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR)
      GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE)
      GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE)
      return ids[0]
    }

    fun deleteTexture(texture: Int) {
      makeCurrent(null)
      GLES20.glDeleteTextures(1, intArrayOf(texture), 0)
    }

    /** Draws [texture] into [target]; `false` if the target's Surface is gone. */
    fun draw(target: Target, texture: Int, matrix: FloatArray, presentationTimeNs: Long?): Boolean {
      return try {
        makeCurrent(target.egl)
        GLES20.glViewport(0, 0, target.width, target.height)
        GLES20.glUseProgram(program)
        GLES20.glActiveTexture(GLES20.GL_TEXTURE0)
        GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, texture)
        GLES20.glUniformMatrix4fv(uTexMatrix, 1, false, matrix, 0)
        GLES20.glEnableVertexAttribArray(aPosition)
        GLES20.glVertexAttribPointer(aPosition, 2, GLES20.GL_FLOAT, false, 0, quad)
        GLES20.glEnableVertexAttribArray(aTexCoord)
        GLES20.glVertexAttribPointer(aTexCoord, 2, GLES20.GL_FLOAT, false, 0, texCoords)
        GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)
        if (presentationTimeNs != null) {
          EGLExt.eglPresentationTimeANDROID(display, target.egl, presentationTimeNs)
        }
        EGL14.eglSwapBuffers(display, target.egl)
      } catch (e: RuntimeException) {
        Log.w(TAG, "Drawing a frame failed", e)
        false
      }
    }

    fun release() {
      EGL14.eglMakeCurrent(display, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_CONTEXT)
      EGL14.eglDestroySurface(display, pbuffer)
      EGL14.eglDestroyContext(display, context)
      EGL14.eglTerminate(display)
    }

    private fun linkProgram(vertex: String, fragment: String): Int {
      val program = GLES20.glCreateProgram()
      GLES20.glAttachShader(program, compile(GLES20.GL_VERTEX_SHADER, vertex))
      GLES20.glAttachShader(program, compile(GLES20.GL_FRAGMENT_SHADER, fragment))
      GLES20.glLinkProgram(program)
      val status = IntArray(1)
      GLES20.glGetProgramiv(program, GLES20.GL_LINK_STATUS, status, 0)
      check(status[0] == GLES20.GL_TRUE) { "GL link failed: ${GLES20.glGetProgramInfoLog(program)}" }
      return program
    }

    private fun compile(type: Int, source: String): Int {
      val shader = GLES20.glCreateShader(type)
      GLES20.glShaderSource(shader, source)
      GLES20.glCompileShader(shader)
      val status = IntArray(1)
      GLES20.glGetShaderiv(shader, GLES20.GL_COMPILE_STATUS, status, 0)
      check(status[0] == GLES20.GL_TRUE) { "GL compile failed: ${GLES20.glGetShaderInfoLog(shader)}" }
      return shader
    }

    private fun floatBuffer(vararg values: Float): FloatBuffer =
      ByteBuffer.allocateDirect(values.size * 4).order(ByteOrder.nativeOrder()).asFloatBuffer().apply {
        put(values)
        position(0)
      }
  }

  private companion object {
    const val TAG = "RnCameraGl"
    const val RELEASE_TIMEOUT_MS = 500L

    /** `EGLExt.EGL_RECORDABLE_ANDROID`: the surface may feed a video encoder. */
    const val EGL_RECORDABLE_ANDROID = 0x3142

    const val VERTEX_SHADER = """
      attribute vec4 aPosition;
      attribute vec4 aTexCoord;
      uniform mat4 uTexMatrix;
      varying vec2 vTexCoord;
      void main() {
        gl_Position = aPosition;
        vTexCoord = (uTexMatrix * aTexCoord).xy;
      }
    """

    const val FRAGMENT_SHADER = """
      #extension GL_OES_EGL_image_external : require
      precision mediump float;
      varying vec2 vTexCoord;
      uniform samplerExternalOES sTexture;
      void main() {
        gl_FragColor = texture2D(sTexture, vTexCoord);
      }
    """
  }
}
