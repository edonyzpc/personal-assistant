import { setIcon } from 'obsidian';

/** Render PA's shared thin-line disclosure chevron before a native summary label. */
export function decorateDisclosureSummary(summary: HTMLElement, label: string): void {
    const icon = summary.createSpan({
        cls: 'pa-settings-disclosure-icon',
        attr: { 'aria-hidden': 'true' },
    });
    setIcon(icon, 'chevron-right');
    summary.createSpan({ cls: 'pa-settings-disclosure-label', text: label });
}
