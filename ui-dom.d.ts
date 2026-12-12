// The UI reads event targets and querySelector results as HTMLElements without casts. These merges loosen
// the DOM typings to match, so tsconfig.ui.json reports bad imports and typos, not DOM narrowing.
interface EventTarget { closest(selector: string): Element | null }
interface Element { dataset: DOMStringMap; focus(): void; blur(): void; select(): void; onclick: any }
