import { MinusIcon } from "../icons";
import { ALPHA_MASK_PRESETS, applyAlphaMask, applyClipPreset, CLIP_PRESETS, clearMask } from "../tools/masks";
import { IconAction, Row, Section, Seg, SelectField, TextField } from "./controls";
import { common, useSelection } from "./use-selection";

const SIZE_OPTIONS = [
  { value: "100% 100%", label: "Stretch (100%)" },
  { value: "contain", label: "Contain" },
  { value: "cover", label: "Cover" },
] as const;

export function MaskSection() {
  const { store, nodes, readOnly, set } = useSelection();
  if (!nodes.length) return null;

  const clipPath = common(nodes, (node) => node.styles.clipPath ?? "");
  const maskImage = common(nodes, (node) => node.styles.maskImage ?? node.styles.WebkitMaskImage ?? "");
  const maskSize = common(nodes, (node) => node.styles.maskSize ?? "100% 100%");

  const hasClip = nodes.some((node) => Boolean(node.styles.clipPath));
  const hasAlpha = nodes.some((node) => Boolean(node.styles.maskImage || node.styles.WebkitMaskImage));
  if (!hasClip && !hasAlpha) return null;

  const mode: "clip" | "alpha" | null = hasClip && !hasAlpha ? "clip" : hasAlpha && !hasClip ? "alpha" : null;

  const matchedClip = clipPath ? (CLIP_PRESETS.find((preset) => preset.value === clipPath)?.id ?? "custom") : null;
  const isSvgMask = Boolean(maskImage?.startsWith('url("data:image/svg+xml'));
  const matchedAlpha = isSvgMask
    ? "svg"
    : maskImage
      ? (ALPHA_MASK_PRESETS.find((preset) => preset.value === maskImage)?.id ?? "custom")
      : null;

  return (
    <Section
      title="Mask"
      action={
        <IconAction label="Remove mask" disabled={readOnly} onClick={() => clearMask(store)}>
          <MinusIcon size={13} />
        </IconAction>
      }
    >
      <Seg
        label="Mask type"
        value={mode}
        disabled={readOnly}
        options={[
          { value: "clip", label: "Shape" },
          { value: "alpha", label: "Alpha" },
        ]}
        onChange={(next) => {
          if (next === "clip") applyClipPreset(store, CLIP_PRESETS[0].value);
          else applyAlphaMask(store, ALPHA_MASK_PRESETS[0].value);
        }}
      />

      {mode === "clip" && (
        <>
          <Row>
            <SelectField
              label="Clip shape"
              className="flex-1"
              value={matchedClip}
              disabled={readOnly}
              placeholder="Custom"
              options={[
                ...CLIP_PRESETS.map((preset) => ({ value: preset.id, label: preset.label })),
                { value: "custom", label: "Custom" },
              ]}
              onChange={(presetId) => {
                const found = CLIP_PRESETS.find((p) => p.id === presetId);
                if (found) applyClipPreset(store, found.value);
              }}
            />
          </Row>
          <TextField
            label="CSS"
            value={clipPath ?? ""}
            placeholder={clipPath === null ? "Mixed" : "circle(50% at 50% 50%)"}
            disabled={readOnly}
            onCommit={(value) => {
              const trimmed = value.trim();
              if (!trimmed) clearMask(store);
              else applyClipPreset(store, trimmed);
            }}
          />
        </>
      )}

      {mode === "alpha" && (
        <>
          <Row>
            <SelectField
              label="Alpha mask"
              className="flex-1"
              value={matchedAlpha}
              disabled={readOnly}
              placeholder="Custom"
              options={[
                ...ALPHA_MASK_PRESETS.map((preset) => ({ value: preset.id, label: preset.label })),
                ...(isSvgMask ? [{ value: "svg", label: "Vector shape (SVG)" }] : []),
                { value: "custom", label: "Custom" },
              ]}
              onChange={(presetId) => {
                const found = ALPHA_MASK_PRESETS.find((p) => p.id === presetId);
                if (found) applyAlphaMask(store, found.value);
              }}
            />
          </Row>
          <Row>
            <SelectField
              label="Mask size"
              className="flex-1"
              value={maskSize}
              disabled={readOnly}
              placeholder="Custom"
              options={[...SIZE_OPTIONS]}
              onChange={(size) => set({ maskSize: size, WebkitMaskSize: size })}
            />
          </Row>
          {!isSvgMask && (
            <TextField
              label="CSS"
              value={maskImage ?? ""}
              placeholder={maskImage === null ? "Mixed" : "linear-gradient(...)"}
              disabled={readOnly}
              onCommit={(value) => {
                const trimmed = value.trim();
                if (!trimmed) clearMask(store);
                else applyAlphaMask(store, trimmed);
              }}
            />
          )}
        </>
      )}
    </Section>
  );
}
