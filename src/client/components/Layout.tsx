/* Resizable panels next to or below each other, on react-resizable-panels. Their sizes are remembered by `id` */

import type { ReactNode } from "react";
import { Group, Panel, Separator } from "react-resizable-panels";

export function Layout({ id, orientation, sizes, children }: { id: string; orientation: "horizontal" | "vertical"; sizes: number[]; children: ReactNode[] }) {
  return (
    <Group id={id} orientation={orientation} className="layout">
      {children.flatMap((child, idx) => [
        idx > 0 && <Separator key={`separator${idx}`} className="layout__separator" />,
        <Panel key={`panel${idx}`} id={`${id}-${idx}`} defaultSize={`${sizes[idx]}%`} minSize="10%">{child}</Panel>
      ])}
    </Group>
  );
}
