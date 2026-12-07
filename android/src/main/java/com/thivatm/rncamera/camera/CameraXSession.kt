package com.thivatm.rncamera.camera

import android.content.Context
import android.util.Log
import android.util.Range
import android.util.Size
import android.view.Surface
import android.view.ViewGroup
import android.widget.FrameLayout
import androidx.camera.core.AspectRatio
import androidx.camera.core.Camera
import androidx.camera.core.CameraEffect
import androidx.camera.core.CameraSelector
import androidx.camera.core.CameraState
import androidx.camera.core.FocusMeteringAction
import androidx.camera.core.Preview
import androidx.camera.core.UseCaseGroup
import androidx.camera.core.resolutionselector.AspectRatioStrategy
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.Observer
import com.thivatm.rncamera.recording.VideoFrameListener
import com.thivatm.rncamera.recording.VideoFrameSource
import com.thivatm.rncamera.recording.VideoSourceRequest

/**
 * [CameraSession] on CameraX, public API only. Owns its own lifecycle so the
 * camera is bound exactly while the controller has it open, independent of
 * the host Activity.
 *
 * One Preview use case carries a [GlFrameRouter] effect: the router draws each
 * camera frame to the preview and, while recording, to the encoder
 * ([VideoFrameSource]). So the stream is chosen once, at [open], for the
 * recording resolution, and starting a recording never rebinds the camera.
 * All calls must happen on the main thread.
 */
class CameraXSession(
  private val context: Context,
  private val container: FrameLayout,
) : CameraSession, VideoFrameSource, LifecycleOwner {

  private val registry = LifecycleRegistry(this)
  override val lifecycle: Lifecycle get() = registry

  private var previewView: PreviewView? = null
  private var provider: ProcessCameraProvider? = null
  private var camera: Camera? = null
  private var router: GlFrameRouter? = null
  private var readyObserver: Observer<CameraState>? = null
  private var recordingObserver: Observer<CameraState>? = null
  private var torch = false
  private var zoom = 1f

  /** Bumped on every open/close so stale async binds are dropped. */
  private var generation = 0

  override fun open(
    position: CameraPosition,
    stream: StreamSettings,
    onReady: () -> Unit,
    onError: (String) -> Unit,
  ) {
    unbind()
    val token = ++generation
    val view = previewView ?: PreviewView(context).also {
      it.implementationMode = PreviewView.ImplementationMode.COMPATIBLE
      container.addView(it, ViewGroup.LayoutParams(MATCH, MATCH))
      previewView = it
    }
    registry.currentState = Lifecycle.State.RESUMED

    val future = ProcessCameraProvider.getInstance(context)
    future.addListener({
      if (token != generation) return@addListener
      try {
        val cameraProvider = future.get()
        val selector = when (position) {
          CameraPosition.FRONT -> CameraSelector.DEFAULT_FRONT_CAMERA
          CameraPosition.BACK -> CameraSelector.DEFAULT_BACK_CAMERA
        }
        if (!cameraProvider.hasCamera(selector)) {
          close()
          onError("This device has no ${position.name.lowercase()} camera")
          return@addListener
        }
        val frameRouter = GlFrameRouter()
        val preview = buildPreview(stream).also { it.surfaceProvider = view.surfaceProvider }
        val group = UseCaseGroup.Builder()
          .addUseCase(preview)
          .addEffect(RouterEffect(frameRouter))
          .build()
        provider = cameraProvider
        router = frameRouter
        val cam = cameraProvider.bindToLifecycle(this, selector, group)
        camera = cam
        applyTorch()
        applyZoom()
        observeReady(cam, onReady)
      } catch (e: Exception) {
        close()
        onError(e.message ?: "The camera could not be opened")
      }
    }, ContextCompat.getMainExecutor(context))
  }

  override fun close() {
    generation++
    unbind()
    if (registry.currentState.isAtLeast(Lifecycle.State.CREATED)) {
      registry.currentState = Lifecycle.State.CREATED
    }
    previewView?.let(container::removeView)
    previewView = null
  }

  override fun setTorch(enabled: Boolean) {
    torch = enabled
    applyTorch()
  }

  override fun setZoom(ratio: Float): Float {
    zoom = ratio
    return applyZoom()
  }

  override fun focusAt(x: Float, y: Float) {
    val control = camera?.cameraControl ?: return
    val point = previewView?.meteringPointFactory?.createPoint(x, y) ?: return
    control.startFocusAndMetering(FocusMeteringAction.Builder(point).build())
  }

  /** The stream the recording resolution needs, in 16:9, at the requested frame rate. */
  private fun buildPreview(stream: StreamSettings): Preview {
    val target = when (stream.resolution) {
      VideoResolution.HD_720P -> Size(1280, 720)
      VideoResolution.FHD_1080P -> Size(1920, 1080)
    }
    val resolution = ResolutionSelector.Builder()
      .setAspectRatioStrategy(AspectRatioStrategy.RATIO_16_9_FALLBACK_AUTO_STRATEGY)
      .setResolutionStrategy(
        ResolutionStrategy(target, ResolutionStrategy.FALLBACK_RULE_CLOSEST_LOWER_THEN_HIGHER),
      )
      .build()
    return Preview.Builder()
      .setResolutionSelector(resolution)
      .apply { if (stream.fps > 0) setTargetFrameRate(Range(stream.fps, stream.fps)) }
      .build()
  }

  /** [onReady] once, when the camera first reports it is open. */
  private fun observeReady(cam: Camera, onReady: () -> Unit) {
    val observer = object : Observer<CameraState> {
      override fun onChanged(value: CameraState) {
        if (value.type != CameraState.Type.OPEN) return
        cam.cameraInfo.cameraState.removeObserver(this)
        if (readyObserver === this) readyObserver = null
        onReady()
      }
    }
    readyObserver = observer
    cam.cameraInfo.cameraState.observe(this, observer)
  }

  private fun applyTorch() {
    val cam = camera ?: return
    if (cam.cameraInfo.hasFlashUnit()) cam.cameraControl.enableTorch(torch)
  }

  private fun applyZoom(): Float {
    val cam = camera ?: return zoom
    val state = cam.cameraInfo.zoomState.value ?: return zoom
    val clamped = zoom.coerceIn(state.minZoomRatio, state.maxZoomRatio)
    cam.cameraControl.setZoomRatio(clamped)
    return clamped
  }

  private fun unbind() {
    stop()
    readyObserver?.let { camera?.cameraInfo?.cameraState?.removeObserver(it) }
    readyObserver = null
    provider?.unbindAll()
    router?.release()
    router = null
    camera = null
  }

  // VideoFrameSource

  override fun start(request: VideoSourceRequest, listener: VideoFrameListener) {
    val cam = camera
    val frameRouter = router
    if (cam == null || frameRouter == null) {
      listener.onSourceLost()
      return
    }
    // Orientation is fixed when recording starts (spec §3.2).
    val rotation = cam.cameraInfo.getSensorRotationDegrees(container.display?.rotation ?: Surface.ROTATION_0)
    frameRouter.requestEncoder { width, height, realtime ->
      listener.onSurfaceRequested(width, height, rotation, realtime) { surface ->
        frameRouter.setEncoderSurface(surface, width, height)
      }
    }
    val observer = Observer<CameraState> { state ->
      // Another app took the camera, or it failed.
      if (state.error != null) listener.onSourceLost()
    }
    cam.cameraInfo.cameraState.observe(this, observer)
    recordingObserver = observer
  }

  override fun stop() {
    recordingObserver?.let { camera?.cameraInfo?.cameraState?.removeObserver(it) }
    recordingObserver = null
    router?.clearEncoder()
  }

  /** The router as a CameraX effect on the Preview stream. */
  private class RouterEffect(router: GlFrameRouter) :
    CameraEffect(PREVIEW, router.executor, router, { e -> Log.e(TAG, "Camera effect failed", e) })

  private companion object {
    const val TAG = "RnCameraSession"
    const val MATCH = ViewGroup.LayoutParams.MATCH_PARENT
  }
}
