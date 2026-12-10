import { IconButton, Tooltip } from "@straye/ui";
import type { ReactNode } from "react";
import { ChevronLeftIcon, PanelIcon } from "~/components/icons";

/**
 * The top of the left panel: back to files, the file's name, and the panel toggle. Its own module so the file
 * route's loading screen can show it without pulling in the editor.
 */
export function FileHeader({
  name,
  onBack,
  onTogglePanel,
  panelOpen,
}: {
  name: ReactNode;
  onBack: () => void;
  onTogglePanel: () => void;
  panelOpen: boolean;
}) {
  return (
    <div className="flex h-12 shrink-0 items-center gap-2.5 px-2.5">
      <Tooltip label="Back to files" shortcut="Ctrl Shift D">
        <IconButton
          label="Back to files"
          onClick={onBack}
          className="rounded-[8px] bg-field text-text shadow-ring hover:bg-hover"
        >
          <ChevronLeftIcon size={14} />
        </IconButton>
      </Tooltip>
      {name}
      <Tooltip label={panelOpen ? "Hide panel" : "Show panel"}>
        <IconButton label={panelOpen ? "Hide panel" : "Show panel"} size={24} onClick={onTogglePanel}>
          <PanelIcon size={14} />
        </IconButton>
      </Tooltip>
    </div>
  );
}
