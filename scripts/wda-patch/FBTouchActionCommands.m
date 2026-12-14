/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 *
 * Modified for iPhone Desktop: adds /fast/touch and /fast/orientation.
 * The stock /actions handler asks the accessibility service which app is in
 * front, and resolves every point through an XCUICoordinate (an accessibility
 * snapshot per point). On recent iOS versions that adds seconds to each tap or
 * swipe. /fast/touch builds the same XCSynthesizedEventRecord directly from
 * screen points in the given interface orientation, so a tap costs only the
 * event itself. /fast/orientation does the slow lookup once, on demand.
 */

#import "FBTouchActionCommands.h"

#import "FBRoute.h"
#import "FBRouteRequest.h"
#import "FBSession.h"
#import "FBXCTestDaemonsProxy.h"
#import "XCPointerEventPath.h"
#import "XCSynthesizedEventRecord.h"
#import "XCUIApplication.h"
#import "XCUIApplication+FBHelpers.h"
#import "XCUIApplication+FBTouchAction.h"

@implementation FBTouchActionCommands

#pragma mark - <FBCommandHandler>

+ (NSArray *)routes
{
  return
  @[
    [[FBRoute POST:@"/actions"] respondWithTarget:self action:@selector(handlePerformW3CTouchActions:)],
    [[FBRoute POST:@"/fast/touch"].withoutSession respondWithTarget:self action:@selector(handleFastTouch:)],
    [[FBRoute GET:@"/fast/orientation"].withoutSession respondWithTarget:self action:@selector(handleFastOrientation:)],
  ];
}

#pragma mark - Commands

+ (id<FBResponsePayload>)handlePerformW3CTouchActions:(FBRouteRequest *)request
{
  XCUIApplication *application = request.session.activeApplication;
  NSArray *actions = (NSArray *)request.arguments[@"actions"];
  NSError *error;
  if (![application fb_performW3CActions:actions elementCache:request.session.elementCache error:&error]) {
    return FBResponseWithUnknownError(error);
  }
  return FBResponseWithOK();
}

// Body: { "points": [ { "x": pt, "y": pt, "t": ms }, ... ], "orientation": 1..4 }
// One finger goes down at the first point, follows the others at their times,
// and lifts at the last one. Coordinates are in points, in the given interface
// orientation (1 portrait, 2 upside down, 3 landscape left, 4 landscape right).
+ (id<FBResponsePayload>)handleFastTouch:(FBRouteRequest *)request
{
  NSArray *points = request.arguments[@"points"];
  if (![points isKindOfClass:NSArray.class] || 0 == points.count) {
    return FBResponseWithUnknownErrorFormat(@"'points' must be a non-empty array");
  }
  long long orientation = [request.arguments[@"orientation"] longLongValue];
  if (orientation < 1 || orientation > 4) {
    orientation = 1;
  }
  XCSynthesizedEventRecord *record = [[XCSynthesizedEventRecord alloc] initWithName:@"Fast touch"
                                                                interfaceOrientation:orientation];
  XCPointerEventPath *path = nil;
  double offset = 0.0;
  for (id item in points) {
    if (![item isKindOfClass:NSDictionary.class]) {
      return FBResponseWithUnknownErrorFormat(@"Each point must be an object with x, y and t");
    }
    NSDictionary *p = (NSDictionary *)item;
    CGPoint point = CGPointMake([p[@"x"] doubleValue], [p[@"y"] doubleValue]);
    offset = MAX(offset, [p[@"t"] doubleValue] / 1000.0);
    if (nil == path) {
      path = [[XCPointerEventPath alloc] initForTouchAtPoint:point offset:offset];
    } else {
      [path moveToPoint:point atOffset:offset];
    }
  }
  [path liftUpAtOffset:offset];
  [record addPointerEventPath:path];
  NSError *error;
  if (![FBXCTestDaemonsProxy synthesizeEventWithRecord:record error:&error]) {
    return FBResponseWithUnknownError(error);
  }
  return FBResponseWithOK();
}

+ (id<FBResponsePayload>)handleFastOrientation:(FBRouteRequest *)request
{
  XCUIApplication *application = XCUIApplication.fb_activeApplication;
  CGRect frame = application.frame;
  return FBResponseWithObject(@{
    @"interfaceOrientation": @(application.interfaceOrientation),
    @"width": @(frame.size.width),
    @"height": @(frame.size.height),
  });
}

@end
