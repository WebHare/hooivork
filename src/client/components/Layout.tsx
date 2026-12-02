/* Resizable panels next to or below each other, on react-resizable-panels. Their sizes are remembered in this browser
   (localStorage) by `id`, so each layout needs an id of its own */

import type { ReactNode } from "react";
import { Group, Panel, Separator, useDefaultLayout } from "react-resizable-panels";

export function Layout({ id, orientation, sizes, children }: { id: string; orientation: "horizontal" | "vertical"; sizes: number[]; children: ReactNode[] }) {
  const panelIds = children.map((_, idx) => `${id}-${idx}`);
  const layout = useDefaultLayout({ id, panelIds, storage: localStorage });
  return (
    <Group id={id} orientation={orientation} className="layout" defaultLayout={layout.defaultLayout} onLayoutChanged={layout.onLayoutChanged}>
      {children.flatMap((child, idx) => [
        idx > 0 && <Separator key={`separator${idx}`} className="layout__separator" />,
        <Panel key={`panel${idx}`} id={panelIds[idx]} defaultSize={`${sizes[idx]}%`} minSize="10%">{child}</Panel>
      ])}
    </Group>
  );
}
