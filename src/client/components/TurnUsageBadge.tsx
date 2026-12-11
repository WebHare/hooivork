/* The $ at the end of each turn in the chat: hovering it (or focusing it) shows the tokens, estimated cost and
   estimated water use of that turn and of all turns up to it. See server/turnusage.ts and "Usage per turn" in doc/conversations.md */

import { Fragment, useLayoutEffect, useRef, useState } from "react";
import type { TurnUsage } from "../api.ts";
import { formatTokens } from "./ContextMeter.tsx";

/** "$0.0123" under a dollar, "$1.23" from a dollar on */
export function formatCost(usd: number) {
  return `$${usd.toFixed(usd < 1 ? 4 : 2)}`;
}

/** Roughly how many litres of water a dollar of API usage takes: the cost stands in for the compute (it weighs the
    kinds of tokens and the size of the model), and the compute for energy and water. Calibrated on about 0.3 Wh for
    a response of a few hundred tokens (~$0.01) and about 3.5 mL per Wh: cooling in the data centre (~0.5 L/kWh)
    plus generating the electricity (~3 L/kWh). See "Usage per turn" in doc/conversations.md. A rough guess: it could
    well be several times lower or higher */
export const waterLitresPerUsd = 0.1;

/** "120 mL" under a litre, "1.2 L" from a litre on. Of the cost in dollars */
export function formatWater(usd: number) {
  const litres = usd * waterLitresPerUsd;
  return litres < 1 ? `${Math.round(litres * 1000)} mL` : `${litres.toFixed(litres < 10 ? 1 : 0)} L`;
}

type Amount = TurnUsage["turn"];

/** The cost, with a "+" when some responses are of a model whose prices aren't known */
function describeCost(amount: Amount) {
  return formatCost(amount.costUsd) + (amount.unpricedModels.length ? "+" : "");
}

function UsagePopup({ usage, style }: { usage: TurnUsage; style: React.CSSProperties }) {
  const { turn, total, subagents, models } = usage;
  const exact = (tokens: number) => tokens.toLocaleString();
  const unpriced = total.unpricedModels;
  return (
    <div className="usage__popup turnusage__popup" role="tooltip" style={style}>
      <div className="usage__group">
        <div className="usage__rowhead">
          <strong>This turn</strong>
          <span className="usage__percent">{describeCost(turn)}</span>
        </div>
        <div className="usage__rowhead">
          <strong>So far</strong>
          <span className="usage__percent">{describeCost(total)}</span>
        </div>
        <div className="usage__rowhead" title="A rough estimate from the cost: cooling the data centre and generating its electricity">
          <span>Water, this turn / so far</span>
          <span className="usage__percent">~{formatWater(turn.costUsd)} / ~{formatWater(total.costUsd)}</span>
        </div>
      </div>
      <dl className="context__table">
        <dt />
        <dd className="context__colhead">This turn</dd>
        <dd className="context__colhead">So far</dd>
        {([
          ["Responses", "responses", "Responses of Claude, subagents included"],
          ["Input", "input", "Input that wasn't read from or written to the cache"],
          ["Cache read", "cacheRead", "Input read from the prompt cache"],
          ["Cache write", "cacheWrite", "Input written to the prompt cache"],
          ["Output", "output", "Generated tokens, thinking included"]
        ] as const).map(([label, key, title]) => <Fragment key={key}>
          <dt title={title}>{label}</dt>
          <dd>{exact(turn[key])}</dd>
          <dd>{exact(total[key])}</dd>
        </Fragment>)}
      </dl>
      {(models.length > 1 || subagents.responses > 0) && <div className="usage__group">
        <strong>This turn per model</strong>
        <dl className="turnusage__models">
          {models.map(model => <Fragment key={model.model}>
            <dt>{model.model}</dt>
            <dd>{model.costUsd === null ? "price unknown" : formatCost(model.costUsd)}</dd>
          </Fragment>)}
        </dl>
        {subagents.responses > 0 && <div className="usage__reset">
          Of which subagents: {formatCost(subagents.costUsd)} ({formatTokens(subagents.input + subagents.cacheRead + subagents.cacheWrite + subagents.output)} tokens)
        </div>}
      </div>}
      {unpriced.length > 0 && <div className="usage__warning">Not in the cost: {unpriced.join(", ")} (prices unknown)</div>}
      <div className="hint">Estimated at API prices from the transcript (since the last compaction), subagents included. On a subscription it counts toward your plan's usage instead. The water is a rough guess from the cost (cooling and electricity), it could be several times lower or higher</div>
    </div>
  );
}

const popupWidth = 300;
const margin = 8;

/** `usage`: the turn that ends here */
export function TurnUsageBadge({ usage }: { usage: TurnUsage }) {
  const [open, setOpen] = useState(false);
  const [style, setStyle] = useState<React.CSSProperties>({ visibility: "hidden" });
  const button = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);

  //Fixed, so the chat's scrolling doesn't cut it off: above the $, or below it if there's no room above
  useLayoutEffect(() => {
    if (!open || !button.current)
      return;
    const rect = button.current.getBoundingClientRect();
    const height = popup.current?.firstElementChild?.getBoundingClientRect().height ?? 0;
    const left = Math.max(margin, Math.min(rect.right - popupWidth, window.innerWidth - popupWidth - margin));
    const above = rect.top - height - margin >= 0;
    setStyle({ position: "fixed", left, width: popupWidth, bottom: "auto", right: "auto", top: above ? rect.top - height - 6 : rect.bottom + 6 });
  }, [open]);

  const label = `This turn ${describeCost(usage.turn)}, so far ${describeCost(usage.total)}; water about ${formatWater(usage.turn.costUsd)} this turn, ${formatWater(usage.total.costUsd)} so far`;
  return (
    <div className="turnusage">
      <button type="button" ref={button} className="turnusage__button" aria-label={label}
        onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}
        onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}
        onKeyDown={event => event.key === "Escape" && setOpen(false)}>$</button>
      {open && <div ref={popup}><UsagePopup usage={usage} style={style} /></div>}
    </div>
  );
}
