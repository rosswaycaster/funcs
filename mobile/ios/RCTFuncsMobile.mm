#import "RCTFuncsMobile.h"
#import "FuncsMobile-Swift.h"

@implementation RCTFuncsMobile {
  FuncsEngine *_engine;
}
RCT_EXPORT_MODULE(FuncsMobile)

+ (BOOL)requiresMainQueueSetup { return NO; }

- (void)request:(NSString *)json resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject {
  dispatch_async(dispatch_get_main_queue(), ^{
    if (!self->_engine) self->_engine = [FuncsEngine new];
    [self->_engine send:json completion:^(NSString *response, NSError *error) {
      if (error) reject(@"E_FUNCS", error.localizedDescription, error);
      else resolve(response);
    }];
  });
}

- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:
    (const facebook::react::ObjCTurboModule::InitParams &)params {
  return std::make_shared<facebook::react::NativeFuncsMobileSpecJSI>(params);
}
@end
