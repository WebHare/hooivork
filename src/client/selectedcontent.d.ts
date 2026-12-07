/* <selectedcontent>: in a customizable select (appearance: base-select), shows a copy of the selected option in the
   select's button. React's types don't know it yet. See AccountSelect.tsx */

import type { DetailedHTMLProps, HTMLAttributes } from "react";

declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      selectedcontent: DetailedHTMLProps<HTMLAttributes<HTMLElement>, HTMLElement>;
    }
  }
}
