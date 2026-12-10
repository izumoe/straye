import { InspectOverlay } from "../inspect/overlay";
import { PrototypeOverlay } from "../prototype/noodles";
import { MeshHandles } from "../shaders/mesh-handles";
import { GradientHandles } from "../tools/gradient-handles";
import { GridOverlay } from "../tools/grid-overlay";
import { GuidesOverlay } from "../tools/guides-overlay";
import { MeasureOverlay } from "../tools/measure-overlay";
import { OrbitGizmo } from "../tools/orbit-gizmo";
import { PathOverlay } from "../tools/path-overlay";
import { RadiusHandles } from "../tools/radius-handles";
import { SmartSpacingHandles } from "../tools/smart-spacing-handles";
import { SpacingHandles } from "../tools/spacing-handles";

// The editing tools' own overlays (layout guides, grid tracks, gap and padding handles, pen and path editing, gradient handles,
// Alt measuring, the 3D orbit gizmo), kept out of overlay.tsx so the selection overlay stays small.

export function ToolOverlays() {
  return (
    <>
      <GuidesOverlay />
      <GridOverlay />
      <SpacingHandles />
      <SmartSpacingHandles />
      <RadiusHandles />
      <PathOverlay />
      <GradientHandles />
      <MeshHandles />
      <MeasureOverlay />
      <OrbitGizmo />
      <PrototypeOverlay />
      <InspectOverlay />
    </>
  );
}
