// SPDX-License-Identifier: Apache-2.0
//
// Desktop mode's refused set and its matchers (#3509): pure rules, no driver.

export {
  BUILT_IN_RULES, builtInRulesAreValid, loadDesktopRules, NEVER_SENDABLE, PLATFORMS, REFUSED_CATEGORIES,
  type BlockedChord, type DesktopRules, type DesktopRulesData, type Platform, type ProtectedProcess, type RefusedCategory, type RefusedTarget,
} from "./rules";
export {
  checkChord, checkClose, checkDesktopTarget, checkRefusedWindow, imageName, markRootWindows,
  type ChordDecision, type DesktopTargetRequest, type MarkedWindow, type ScreenState, type TargetCategory, type TargetDecision, type TargetRefusal, type WindowFacts, type WindowOwner,
} from "./match";
