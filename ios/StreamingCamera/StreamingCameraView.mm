#import "StreamingCameraView.h"
#import "RnCameraSwift.h"

#import <react/renderer/components/RnCameraSpec/ComponentDescriptors.h>
#import <react/renderer/components/RnCameraSpec/EventEmitters.h>
#import <react/renderer/components/RnCameraSpec/Props.h>
#import <react/renderer/components/RnCameraSpec/RCTComponentViewHelpers.h>

using namespace facebook::react;

@interface StreamingCameraView () <RCTStreamingCameraViewProtocol>
@end

@implementation StreamingCameraView {
  StreamingCameraHostView *_hostView;
}

+ (ComponentDescriptorProvider)componentDescriptorProvider
{
  return concreteComponentDescriptorProvider<StreamingCameraComponentDescriptor>();
}

- (instancetype)initWithFrame:(CGRect)frame
{
  if (self = [super initWithFrame:frame]) {
    static const auto defaultProps = std::make_shared<const StreamingCameraProps>();
    _props = defaultProps;

    _hostView = [[StreamingCameraHostView alloc] initWithFrame:frame];
    __weak StreamingCameraView *weakSelf = self;
    _hostView.onCameraError = ^(NSString *code, NSString *message) {
      [weakSelf emitCameraErrorWithCode:code message:message];
    };
    _hostView.onCameraReady = ^{
      [weakSelf emitCameraReady];
    };
    self.contentView = _hostView;
  }
  return self;
}

- (void)updateProps:(Props::Shared const &)props oldProps:(Props::Shared const &)oldProps
{
  const auto &newProps = *std::static_pointer_cast<const StreamingCameraProps>(props);

  _hostView.position = newProps.cameraPosition == StreamingCameraCameraPosition::Front ? @"front" : @"back";
  _hostView.torch = newProps.torch;
  _hostView.zoom = newProps.zoom;
  _hostView.enablePinchToZoom = newProps.enablePinchToZoom;
  _hostView.enableTapToFocus = newProps.enableTapToFocus;
  _hostView.videoCodec = newProps.videoCodec == StreamingCameraVideoCodec::Hevc ? @"hevc" : @"h264";
  _hostView.videoResolution = [NSString stringWithUTF8String:newProps.videoResolution.c_str()];
  _hostView.videoFps = newProps.videoFps;
  _hostView.videoBitrate = newProps.videoBitrate;
  _hostView.audio = newProps.audio;
  _hostView.isActive = newProps.isActive;

  [super updateProps:props oldProps:oldProps];
}

- (void)handleCommand:(const NSString *)commandName args:(const NSArray *)args
{
  RCTStreamingCameraHandleCommand(self, commandName, args);
}

- (void)startRecording:(NSString *)recordingId
{
  [_hostView startRecording:recordingId];
}

- (void)stopRecording:(NSString *)reason
{
  [_hostView stopRecording:reason];
}

- (void)emitCameraReady
{
  if (!_eventEmitter) {
    return;
  }
  std::static_pointer_cast<const StreamingCameraEventEmitter>(_eventEmitter)->onCameraReady({});
}

- (void)emitCameraErrorWithCode:(NSString *)code message:(NSString *)message
{
  if (!_eventEmitter) {
    return;
  }
  std::static_pointer_cast<const StreamingCameraEventEmitter>(_eventEmitter)
      ->onCameraError({.code = std::string(code.UTF8String), .message = std::string(message.UTF8String)});
}

@end
