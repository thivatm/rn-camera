package com.thivatm.rncamera.camera

import org.junit.Assert.assertEquals
import org.junit.Test

class StreamingCameraControllerTest {
  private val session = FakeCameraSession()
  private val granted = mutableSetOf<String>()
  private val errors = mutableListOf<CameraError>()
  private var readyEvents = 0
  private val controller = StreamingCameraController(
    session = session,
    isGranted = { it in granted },
    onError = { errors += it },
    onReady = { readyEvents++ },
  )

  @Test
  fun reportsReadyOnceTheCameraStreams() {
    granted += setOf(CAMERA, MICROPHONE)

    controller.start()
    assertEquals(0, readyEvents)
    session.becomeReady()

    assertEquals(1, readyEvents)
  }

  @Test
  fun opensTheStreamForTheRecordingResolutionAndFrameRate() {
    granted += setOf(CAMERA, MICROPHONE)
    controller.setVideoResolution("720p")
    controller.setVideoFps(60)

    controller.start()

    assertEquals(StreamSettings(VideoResolution.HD_720P, 60), session.stream)
    assertEquals(1, session.opens)
  }

  @Test
  fun changingTheResolutionReopensTheCamera() {
    granted += setOf(CAMERA, MICROPHONE)
    controller.start()

    controller.setVideoResolution("720p")
    controller.setVideoResolution("720p")

    assertEquals(StreamSettings(VideoResolution.HD_720P, 0), session.stream)
    assertEquals(2, session.opens)
  }

  @Test
  fun isActiveFalseReleasesTheCameraAndTrueOpensItAgain() {
    granted += setOf(CAMERA, MICROPHONE)
    controller.start()

    controller.setActive(false)
    assertEquals(null, session.openedAt)

    controller.setActive(true)
    assertEquals(CameraPosition.BACK, session.openedAt)
    assertEquals(2, session.opens)
  }

  @Test
  fun isActiveFalseBeforeStartKeepsTheCameraClosed() {
    granted += setOf(CAMERA, MICROPHONE)
    controller.setActive(false)

    controller.start()
    assertEquals(null, session.openedAt)

    controller.setActive(true)
    assertEquals(CameraPosition.BACK, session.openedAt)
  }

  @Test
  fun isActiveTrueWhileOffScreenDoesNotOpenTheCamera() {
    granted += setOf(CAMERA, MICROPHONE)
    controller.setActive(false)
    controller.setActive(true)

    assertEquals(null, session.openedAt)
  }

  @Test
  fun withoutCameraPermissionItShowsNothingAndReportsAnError() {
    controller.start()

    assertEquals(null, session.openedAt)
    assertEquals(listOf("permissionMissing"), errors.map { it.code })
  }

  @Test
  fun withPermissionItOpensTheBackCameraByDefault() {
    granted += setOf(CAMERA, MICROPHONE)

    controller.start()

    assertEquals(CameraPosition.BACK, session.openedAt)
    assertEquals(emptyList<CameraError>(), errors)
  }

  @Test
  fun propsSetBeforeStartAreAppliedWhenThePreviewOpens() {
    granted += setOf(CAMERA, MICROPHONE)
    controller.setPosition("front")
    controller.setTorch(true)
    controller.setZoom(2.5f)

    controller.start()

    assertEquals(CameraPosition.FRONT, session.openedAt)
    assertEquals(true, session.torchOn)
    assertEquals(2.5f, session.zoomRatio)
  }

  @Test
  fun withAudioOnAMissingMicrophonePermissionAlsoShowsNothing() {
    granted += CAMERA

    controller.start()

    assertEquals(null, session.openedAt)
    assertEquals(listOf("permissionMissing"), errors.map { it.code })
  }

  @Test
  fun withAudioOffOnlyTheCameraPermissionIsNeeded() {
    granted += CAMERA
    controller.setAudio(false)

    controller.start()

    assertEquals(CameraPosition.BACK, session.openedAt)
    assertEquals(emptyList<CameraError>(), errors)
  }

  @Test
  fun propChangesWhileOpenReachTheCamera() {
    granted += setOf(CAMERA, MICROPHONE)
    controller.start()

    controller.setTorch(true)
    controller.setZoom(3f)
    controller.setPosition("front")

    assertEquals(CameraPosition.FRONT, session.openedAt)
    assertEquals(true, session.torchOn)
    assertEquals(3f, session.zoomRatio)
  }

  @Test
  fun stopReleasesTheCameraAndPropChangesDoNotReopenIt() {
    granted += setOf(CAMERA, MICROPHONE)
    controller.start()

    controller.stop()
    controller.setPosition("front")

    assertEquals(null, session.openedAt)
    assertEquals(1, session.opens)
  }

  @Test
  fun aCameraThatCannotBeOpenedIsReportedAsUnavailable() {
    granted += setOf(CAMERA, MICROPHONE)
    session.failOpenWith = "No front camera"
    controller.setPosition("front")

    controller.start()

    assertEquals(listOf(CameraError("cameraUnavailable", "No front camera")), errors)
  }

  @Test
  fun gesturesDoNothingUnlessEnabled() {
    granted += setOf(CAMERA, MICROPHONE)
    controller.start()

    controller.onPinch(2f)
    controller.onTap(10f, 20f)

    assertEquals(1f, session.zoomRatio)
    assertEquals(emptyList<Pair<Float, Float>>(), session.focusPoints)
  }

  @Test
  fun pinchScalesTheCurrentZoomWithinTheCameraRange() {
    granted += setOf(CAMERA, MICROPHONE)
    session.zoomRange = 1f..4f
    controller.setEnablePinchToZoom(true)
    controller.setZoom(1.5f)
    controller.start()

    controller.onPinch(2f)
    assertEquals(3f, session.zoomRatio)

    controller.onPinch(2f)
    assertEquals(4f, session.zoomRatio)

    controller.onPinch(0.5f)
    assertEquals(2f, session.zoomRatio)
  }

  @Test
  fun tapFocusesWhereTheUserTapped() {
    granted += setOf(CAMERA, MICROPHONE)
    controller.setEnableTapToFocus(true)
    controller.start()

    controller.onTap(10f, 20f)

    assertEquals(listOf(10f to 20f), session.focusPoints)
  }

  @Test
  fun videoSettingsDefaultToTheSpecWithFpsAndBitrateLeftToTheEncoder() {
    controller.setVideoCodec(null)
    controller.setVideoResolution(null)

    assertEquals(VideoSettings(codec = VideoCodec.H264, resolution = VideoResolution.FHD_1080P, fps = 0, bitrate = 0), controller.video)
  }

  @Test
  fun videoSettingsAreStoredForRecording() {
    controller.setVideoCodec("hevc")
    controller.setVideoResolution("720p")
    controller.setVideoFps(60)
    controller.setVideoBitrate(2_000_000)

    assertEquals(VideoSettings(codec = VideoCodec.HEVC, resolution = VideoResolution.HD_720P, fps = 60, bitrate = 2_000_000), controller.video)
  }

  @Test
  fun startingAgainWhileOpenKeepsTheCurrentPreview() {
    granted += setOf(CAMERA, MICROPHONE)
    controller.start()

    controller.start()

    assertEquals(1, session.opens)
  }

  @Test
  fun permissionGrantedLaterOpensThePreviewOnTheNextStart() {
    controller.start()
    controller.stop()
    granted += setOf(CAMERA, MICROPHONE)

    controller.start()

    assertEquals(CameraPosition.BACK, session.openedAt)
  }

  private companion object {
    const val CAMERA = "android.permission.CAMERA"
    const val MICROPHONE = "android.permission.RECORD_AUDIO"
  }
}

/** Stands in for CameraX. Records what the controller asked the camera to do. */
class FakeCameraSession : CameraSession {
  var openedAt: CameraPosition? = null
  var opens = 0
  var torchOn = false
  var zoomRatio = 1f
  var zoomRange = 1f..10f
  val focusPoints = mutableListOf<Pair<Float, Float>>()
  var failOpenWith: String? = null
  var stream: StreamSettings? = null
  private var onReady: (() -> Unit)? = null

  override fun open(
    position: CameraPosition,
    stream: StreamSettings,
    onReady: () -> Unit,
    onError: (String) -> Unit,
  ) {
    failOpenWith?.let {
      onError(it)
      return
    }
    openedAt = position
    this.stream = stream
    this.onReady = onReady
    opens++
  }

  /** CameraX reports the camera open. */
  fun becomeReady() {
    onReady?.invoke()
  }

  override fun close() {
    openedAt = null
    onReady = null
  }

  override fun setTorch(enabled: Boolean) {
    torchOn = enabled
  }

  override fun setZoom(ratio: Float): Float {
    zoomRatio = ratio.coerceIn(zoomRange)
    return zoomRatio
  }

  override fun focusAt(x: Float, y: Float) {
    focusPoints += x to y
  }
}
