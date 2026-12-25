import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { runInNewContext } from 'node:vm';
import { installObsidianDocumentHelpers } from './helpers/obsidian-dom';

jest.mock('obsidian', () => ({
    App: class { },
    Notice: jest.fn(),
    setIcon: jest.fn(),
    TFile: class {
        path: string;
        constructor(path: string) { this.path = path; }
    },
    normalizePath: (path: string) => {
        const normalized = path
            .replace(/\\/g, '/')
            .replace(/\/+/g, '/')
            .replace(/\/$/g, '');
        return normalized === '' ? '.' : normalized;
    },
    Platform: { isDesktop: true, isMobile: false },
    // Tests record every debounce wrapper that is created so they can assert
    // *which* callback was deferred (vs. fired synchronously). The wrapper
    // exposes `pending`/`runs` so `hide()`'s flush path can also be verified.
    debounce: <T extends unknown[], V>(cb: (...args: T) => V, _timeout: number, _resetTimer = true) => {
        const record: { calls: T[]; cancelled: number; runs: number; pending: boolean; lastArgs?: T } = {
            calls: [],
            cancelled: 0,
            runs: 0,
            pending: false,
        };
        const debounced = ((...args: T) => {
            record.calls.push(args);
            record.lastArgs = args;
            record.pending = true;
            return debounced;
        }) as ((...args: T) => unknown) & {
            cancel: () => unknown;
            run: () => unknown;
            __record: typeof record;
            __cb: (...args: T) => V;
        };
        debounced.cancel = () => {
            record.cancelled += 1;
            record.pending = false;
            return debounced;
        };
        debounced.run = () => {
            record.runs += 1;
            const args = record.lastArgs ?? ([] as unknown as T);
            record.pending = false;
            return cb(...args);
        };
        debounced.__record = record;
        debounced.__cb = cb;
        const globalObj = globalThis as typeof globalThis & {
            __paDebounceRecords?: Array<typeof record>;
        };
        globalObj.__paDebounceRecords = globalObj.__paDebounceRecords ?? [];
        globalObj.__paDebounceRecords.push(record);
        return debounced;
    },
    PluginSettingTab: class {
        app: unknown;
        containerEl = { empty: jest.fn() };
        constructor(app: unknown, _plugin: unknown) { this.app = app; }
    },
    Modal: class {
        app: unknown;
        contentEl: HTMLElement;
        containerEl: HTMLElement;
        modalEl: HTMLElement;
        closed = false;
        constructor(app: unknown) {
            this.app = app;
            this.contentEl = document.createElement('div');
            this.containerEl = document.createElement('div');
            this.modalEl = document.createElement('div');
        }
        open() {
            const globalObj = globalThis as typeof globalThis & { __paModalInstances?: unknown[] };
            globalObj.__paModalInstances = globalObj.__paModalInstances ?? [];
            globalObj.__paModalInstances.push(this);
            const openError = (globalThis as typeof globalThis & { __paModalOpenError?: unknown })
                .__paModalOpenError;
            if (openError) {
                throw openError;
            }
            (this as unknown as { onOpen?: () => void }).onOpen?.();
            return this;
        }
        close() {
            const closeError = (globalThis as typeof globalThis & { __paModalCloseError?: unknown })
                .__paModalCloseError;
            if (closeError) {
                throw closeError;
            }
            this.closed = true;
            (this as unknown as { onClose?: () => void }).onClose?.();
        }
    },
	        Setting: class {
	        containerEl: unknown;
	        controlEl: HTMLElement;
	        settingEl: HTMLElement;
        descEl: HTMLElement;
	        record: {
	            name?: string;
            desc?: string;
            toggles: Array<{ value?: boolean; disabled?: boolean; onChange?: (value: boolean) => unknown }>;
            dropdowns: Array<{
                value?: string;
                options: Array<{ value: string; text: string }>;
                onChange?: (value: string) => unknown;
            }>;
            buttons: Array<{ text?: string; disabled?: boolean; onClick?: () => unknown | Promise<unknown> }>;
            texts: Array<{
                value?: unknown;
                placeholder?: string;
                onChange?: (value: string) => unknown;
                setValueCalls: unknown[];
                inputEl?: HTMLInputElement & { addClass: (cls: string) => unknown };
            }>;
            colorPickers: Array<{ value?: string; onChange?: (value: string) => unknown; setValueCalls: unknown[] }>;
        };

	        constructor(containerEl: unknown) {
	            this.containerEl = containerEl;
	            this.descEl = document.createElement('div');
	            this.controlEl = document.createElement('div');
	            this.settingEl = this.controlEl;
	            (containerEl as { appendChild?: (child: unknown) => unknown })?.appendChild?.(this.controlEl);
	            this.record = { toggles: [], dropdowns: [], buttons: [], texts: [], colorPickers: [] };
            Object.assign(this.record, { controlEl: this.controlEl, descEl: this.descEl });
            Object.defineProperty(this.record, 'desc', {
                get: () => mockDomTextContent(this.descEl as unknown as MockDomNode),
            });
            const globalObj = globalThis as typeof globalThis & {
                __paSettingRecords?: Array<{
                    name?: string;
                    desc?: string;
                    toggles: Array<{ value?: boolean; disabled?: boolean; onChange?: (value: boolean) => unknown }>;
                    dropdowns: Array<{
                        value?: string;
                        options: Array<{ value: string; text: string }>;
                        onChange?: (value: string) => unknown;
                    }>;
                    buttons: Array<{ text?: string; disabled?: boolean; onClick?: () => unknown | Promise<unknown> }>;
                    texts: Array<{
                        value?: unknown;
                        placeholder?: string;
                        onChange?: (value: string) => unknown;
                        setValueCalls: unknown[];
                        inputEl?: HTMLInputElement & { addClass: (cls: string) => unknown };
                    }>;
                    colorPickers: Array<{ value?: string; onChange?: (value: string) => unknown; setValueCalls: unknown[] }>;
                }>;
            };
            globalObj.__paSettingRecords = globalObj.__paSettingRecords ?? [];
            globalObj.__paSettingRecords.push(this.record);
        }

        setName(name: unknown) {
            this.record.name = mockStringifyText(name);
            return this;
        }

        setDesc(desc: unknown) {
            const target = this.descEl as unknown as MockDomNode;
            target.empty();
            // Obsidian setText uses its own realm's DocumentFragment constructor.
            if (desc instanceof MockDocumentFragment) {
                target.appendText(desc.textContent || desc.innerText);
                for (const child of desc.children) target.appendChild(child);
            } else target.setText(mockStringifyText(desc));
            return this;
        }

        setHeading() {
            return this;
        }

        addToggle(callback: (toggle: {
            setValue: (value: boolean) => unknown;
            setDisabled: (disabled: boolean) => unknown;
            onChange: (onChange: (value: boolean) => unknown) => unknown;
        }) => void) {
            const toggle: { value?: boolean; disabled: boolean; onChange?: (value: boolean) => unknown } = {
                value: undefined,
                disabled: false,
                onChange: undefined,
            };
            this.record.toggles.push(toggle);
            const toggleComponent = {
                setValue: (value: boolean) => {
                    toggle.value = value;
                    if ((globalThis as typeof globalThis & { __paToggleSetValueEmitsChange?: boolean }).__paToggleSetValueEmitsChange) {
                        void toggle.onChange?.(value);
                    }
                    return toggleComponent;
                },
                setDisabled: (disabled: boolean) => {
                    toggle.disabled = disabled;
                    return toggleComponent;
                },
                onChange: (onChange: (value: boolean) => unknown) => {
                    toggle.onChange = onChange;
                    return toggleComponent;
                },
            };
            callback(toggleComponent);
            return this;
        }

        addText(callback: (text: {
            inputEl: HTMLInputElement & { addClass: (cls: string) => unknown };
            setPlaceholder: (value: string) => unknown;
            setValue: (value: unknown) => unknown;
            onChange: (onChange: (value: string) => unknown) => unknown;
        }) => void) {
            const text: {
                value?: unknown;
                placeholder?: string;
                onChange?: (value: string) => unknown;
                setValueCalls: unknown[];
                inputEl?: HTMLInputElement & { addClass: (cls: string) => unknown };
            } = { setValueCalls: [] };
            this.record.texts.push(text);
            const inputEl = {
                readOnly: false,
                type: 'text',
                value: '',
                addClass: jest.fn(),
                addEventListener: jest.fn(),
                dispatchEvent: jest.fn(),
                focus: jest.fn(),
                select: jest.fn(),
                autocomplete: '',
                autocapitalize: '',
                spellcheck: true,
                setAttribute: jest.fn(),
                removeAttribute: jest.fn(),
            } as unknown as HTMLInputElement & { addClass: (cls: string) => unknown };
            text.inputEl = inputEl;
            const textComponent = {
                inputEl,
                setPlaceholder: (value: string) => {
                    text.placeholder = value;
                    return textComponent;
                },
                setValue: (value: unknown) => {
                    text.value = value;
                    inputEl.value = String(value ?? '');
                    text.setValueCalls.push(value);
                    return textComponent;
                },
                onChange: (onChange: (value: string) => unknown) => {
                    text.onChange = (value) => {
                        text.value = value;
                        inputEl.value = value;
                        return onChange(value);
                    };
                    return textComponent;
                },
            };
            callback(textComponent);
            return this;
        }

        addTextArea(callback: (text: {
            inputEl: HTMLTextAreaElement;
            setPlaceholder: (value: string) => unknown;
            setValue: (value: unknown) => unknown;
            onChange: (onChange: (value: string) => unknown) => unknown;
        }) => void) {
            const text: {
                value?: unknown;
                placeholder?: string;
                onChange?: (value: string) => unknown;
            } = {};
            const inputEl = { rows: 6 } as unknown as HTMLTextAreaElement;
            const textAreaComponent = {
                inputEl,
                setPlaceholder: (value: string) => {
                    text.placeholder = value;
                    return textAreaComponent;
                },
                setValue: (value: unknown) => {
                    text.value = value;
                    return textAreaComponent;
                },
                onChange: (onChange: (value: string) => unknown) => {
                    text.onChange = onChange;
                    return textAreaComponent;
                },
            };
            callback(textAreaComponent);
            return this;
        }

        addDropdown(callback: (dropdown: {
            addOption: (value: string, text: string) => unknown;
            setValue: (value: string) => unknown;
            setDisabled: (value: boolean) => unknown;
            onChange: (onChange: (value: string) => unknown) => unknown;
            selectEl: { querySelector: (selector: string) => { setAttribute: (name: string, value: string) => void } | null };
        }) => void) {
            const dropdown: {
                value?: string;
                disabled?: boolean;
                options: Array<{ value: string; text: string }>;
                onChange?: (value: string) => unknown;
            } = {
                value: undefined,
                options: [],
                onChange: undefined,
            };
            this.record.dropdowns.push(dropdown);
            const dropdownComponent = {
                addOption: (value: string, text: string) => {
                    dropdown.options.push({ value, text });
                    return dropdownComponent;
                },
                setValue: (value: string) => {
                    dropdown.value = value;
                    return dropdownComponent;
                },
                setDisabled: (value: boolean) => {
                    dropdown.disabled = value;
                    return dropdownComponent;
                },
                onChange: (onChange: (value: string) => unknown) => {
                    dropdown.onChange = onChange;
                    return dropdownComponent;
                },
                selectEl: {
                    setAttribute: jest.fn(),
                    querySelector: (_selector: string) => ({ setAttribute: jest.fn() }),
                    dataset: {} as Record<string, string>,
                    disabled: false,
                },
            };
            callback(dropdownComponent);
            return this;
        }

        addButton(callback: (button: {
            buttonEl: unknown;
            setCta: () => unknown;
            setButtonText: (text: string) => unknown;
            setDisabled: (disabled: boolean) => unknown;
            setWarning: () => unknown;
            onClick: (callback: () => void) => unknown;
        }) => void) {
            const button: { text?: string; disabled?: boolean; onClick?: () => unknown | Promise<unknown> } = {};
            this.record.buttons.push(button);
            const buttonComponent = {
                buttonEl: {
                    createSpan: jest.fn(),
                    dataset: {} as Record<string, string>,
                    setAttribute: jest.fn(),
                },
                setCta: () => buttonComponent,
                setButtonText: (text: string) => {
                    button.text = text;
                    return buttonComponent;
                },
                setDisabled: (disabled: boolean) => {
                    button.disabled = disabled;
                    return buttonComponent;
                },
                setWarning: () => buttonComponent,
                onClick: (cb: () => void) => {
                    button.onClick = cb;
                    return buttonComponent;
                },
            };
            callback(buttonComponent);
            return this;
        }

        addColorPicker(callback: (picker: {
            setValue: (value: string) => unknown;
            onChange: (callback: (value: string) => unknown) => unknown;
        }) => void) {
            const colorPicker: { value?: string; onChange?: (value: string) => unknown; setValueCalls: unknown[] } = {
                setValueCalls: [],
            };
            this.record.colorPickers.push(colorPicker);
            const pickerComponent = {
                setValue: (value: string) => {
                    colorPicker.value = value;
                    colorPicker.setValueCalls.push(value);
                    return pickerComponent;
                },
                onChange: (cb: (value: string) => unknown) => {
                    colorPicker.onChange = cb;
                    return pickerComponent;
                },
            };
            callback(pickerComponent);
            return this;
        }

        addExtraButton(callback: (button: {
            setIcon: (icon: string) => unknown;
            setTooltip: (tooltip: string) => unknown;
            setDisabled: (disabled: boolean) => unknown;
            onClick: (callback: () => unknown) => unknown;
        }) => void) {
            const button: { text?: string; disabled?: boolean; onClick?: () => unknown } = {};
            this.record.buttons.push(button);
            const buttonComponent = {
                setIcon: (_icon: string) => buttonComponent,
                setTooltip: (tooltip: string) => {
                    button.text = tooltip;
                    return buttonComponent;
                },
                setDisabled: (disabled: boolean) => {
                    button.disabled = disabled;
                    return buttonComponent;
                },
                onClick: (onClick: () => unknown) => {
                    button.onClick = onClick;
                    return buttonComponent;
                },
            };
            callback(buttonComponent);
            return this;
        }

	        addComponent(callback: (el: HTMLElement) => unknown) {
	            const el = document.createElement('div');
	            callback(el);
	            (this.controlEl as { appendChild?: (child: unknown) => unknown })?.appendChild?.(el);
	            return this;
	        }
    },
}));

jest.mock('../src/confirm', () => {
    const globalObj = globalThis as typeof globalThis & { __paConfirmDecision?: boolean };
    return {
        confirmUserAction: jest.fn(async () => globalObj.__paConfirmDecision ?? false),
    };
});

jest.mock('../src/stats-view', () => ({ STAT_PREVIEW_TYPE: 'stat-preview' }));
jest.mock('../src/chat/image-management-modal', () => ({
    ...jest.requireActual<typeof import('../src/chat/image-management-modal')>('../src/chat/image-management-modal'),
    ImageManagementModal: jest.fn().mockImplementation(() => ({ open: jest.fn() })),
}));
jest.mock('../src/stats/stats-store', () => ({ normalizeStatisticsView: (view: string) => view }));
jest.mock('../src/utils', () => ({
    KEYCHAIN_API_TOKEN_ID: 'pa-api-token',
    hasSecretValue: (secret: string | null) => secret !== null && secret !== '',
}));

import {
    CONTEXT_PAGER_DEFAULTS,
    DATA_BOUNDARY_DEFAULTS,
    DEFAULT_SETTINGS,
    PROVIDER_PRESETS,
    SettingTab,
    buildPaLegalLinks,
    BUNDLED_SHARE_CARD_FONT_LICENSE_TEXT,
    isFreshInstall,
    isLegacyV1Install,
    mergeContextPagerSettings,
    mergeDataBoundarySettings,
    mergeLoadedSettings,
    mergeMaintenanceReviewSettings,
    mergeMemoryGovernanceSettings,
    hasDeprecatedSimpleSettingsFields,
    omitDeprecatedSimpleSettingsFields,
    normalizeFeaturedImageCount,
    normalizeFeaturedImageModel,
    mergeSavedInsightSettings,
    safeParseInt,
} from '../src/settings';
import { confirmUserAction } from '../src/confirm';
import type { MemoryStatusSnapshot } from '../src/memory-manager';
import { pluginT } from '../src/locales/plugin';
import type { SettingsPermissionPatch } from '../src/plugin/settings-persistence';
import { MOCK_LICENSE_TIER } from '../src/ai-services/capability-types';
import { buildMemoryControlCenterSnapshot } from '../src/pa/memory-control-center';
import { createConnectionDefaults } from '../src/ai-services/provider-definitions';
import { resolveAIConnection } from '../src/ai-services/ai-connection-resolver';
import { resolveImageGenerationConnection } from '../src/ai-services/image-generation-connection';
import {
    manualChatContextWindowTokens,
    resolveChatContextWindow,
} from '../src/ai-services/chat-model-context-window';
import { createSelectionPreview } from '../src/ai-services/ai-connection-selection';
import type { AIConnection, AIConnectionsSettings } from '../src/ai-services/ai-connection-types';
import type {
    AIConnectionSelectionResult,
    PluginAIConfiguration,
} from '../src/ai-services/plugin-configuration';
import { AIConnectionsSettingsView } from '../src/components/ai-connections-settings';

function mockStringifyText(value: unknown): string {
    return value instanceof MockDocumentFragment ? mockDomTextContent(value) : String(value ?? '');
}

function mockDomTextContent(node: MockDomNode): string {
    return (node.textContent || node.innerText) + node.children.map(mockDomTextContent).join('');
}

type MockElOptions = {
    text?: string;
    cls?: string | string[];
    attr?: Record<string, string>;
};

class MockDomNode {
    children: MockDomNode[] = [];
    parentElement: MockDomNode | null = null;
    isConnected = true;
    hidden = false;
    checked = false;
    disabled = false;
    open = false;
    onclick?: () => void;
    href = '';
    innerText = '';
    textContent = '';
    type = '';
    value = '';
    dataset: Record<string, string> = {};
    classes: string[] = [];
    attrs: Record<string, string> = {};
    focus = jest.fn();
    scrollIntoView = jest.fn();
    private eventListeners: Record<string, Array<(event: unknown) => unknown>> = {};

    constructor(readonly tagName: string) { }

    setText(text: string) {
        this.innerText = text;
        this.textContent = text;
        return this;
    }

    setAttr(name: string, value: string) {
        this.attrs[name] = value;
        if (name === 'type') this.type = value;
        if (name === 'value') this.value = value;
        if (name.startsWith('data-')) {
            const datasetKey = name.slice(5).replace(/-([a-z])/g, (_match, letter: string) => letter.toUpperCase());
            this.dataset[datasetKey] = value;
        }
        return this;
    }

    setAttribute(name: string, value: string) {
        this.setAttr(name, value);
    }

    getAttribute(name: string) {
        return this.attrs[name] ?? null;
    }

    addClass(cls: string) {
        this.classes.push(cls);
        return this;
    }

    setCssStyles(styles: Record<string, string>) {
        for (const [name, value] of Object.entries(styles)) {
            this.attrs[`style:${name}`] = value;
        }
        return this;
    }

    setCssProps(props: Record<string, string>) {
        for (const [name, value] of Object.entries(props)) {
            this.attrs[`css:${name}`] = value;
        }
        return this;
    }

    appendChild(child: MockDomNode) {
        child.parentElement = this;
        this.children.push(child);
        return child;
    }

    remove = jest.fn(() => {
        if (this.parentElement) {
            this.parentElement.children = this.parentElement.children.filter((child) => child !== this);
        }
        this.parentElement = null;
        this.isConnected = false;
    });

    appendText(text: string) {
        this.innerText += text;
        this.textContent += text;
    }

    addEventListener(type: string, callback: (event: unknown) => unknown) {
        this.eventListeners[type] = this.eventListeners[type] ?? [];
        this.eventListeners[type].push(callback);
    }

    removeEventListener(type: string, callback: (event: unknown) => unknown) {
        this.eventListeners[type] = (this.eventListeners[type] ?? [])
            .filter((listener) => listener !== callback);
    }

    dispatchEvent(event: { type: string; key?: string; target?: unknown; preventDefault?: () => void } | string) {
        const eventObject = typeof event === 'string' ? { type: event } : event;
        for (const callback of this.eventListeners[eventObject.type] ?? []) {
            callback(eventObject);
        }
        return true;
    }

    createEl(tagName: string, options?: MockElOptions | undefined, callback?: (element: MockDomNode) => void) {
        const child = new MockDomNode(tagName);
        child.parentElement = this;
        if (options?.text) child.setText(options.text);
        if (options?.cls) {
            child.classes = Array.isArray(options.cls) ? [...options.cls] : options.cls.split(/\s+/);
        }
        if (options?.attr) {
            for (const [name, value] of Object.entries(options.attr)) {
                child.setAttr(name, value);
            }
        }
        this.children.push(child);
        callback?.(child);
        return child;
    }

    createDiv(options?: MockElOptions | undefined, callback?: (element: MockDomNode) => void) {
        return this.createEl('div', options, callback);
    }

    empty() {
        for (const child of this.children) {
            child.parentElement = null;
            child.isConnected = false;
        }
        this.children = [];
    }

    createSpan(options?: MockElOptions) {
        return this.createEl('span', options);
    }

    findAll(selector: string): MockDomNode[] {
        const selectorGroups = selector.split(',').map((part) => part.trim()).filter(Boolean);
        const matches = (node: MockDomNode, part: string): boolean => {
            if (part.includes(' ')) {
                return matches(node, part.split(/\s+/).pop() ?? part);
            }
            if (part.startsWith('.')) {
                return node.classes.includes(part.slice(1));
            }
            if (part.startsWith('#')) {
                return node.attrs.id === part.slice(1);
            }
            const attr = part.match(/^\[([\w-]+)="([^"]+)"\]$/);
            if (attr) return node.attrs[attr[1]] === attr[2];
            return node.tagName.toLowerCase() === part.toLowerCase();
        };
        const results: MockDomNode[] = [];
        const walk = (node: MockDomNode): void => {
            for (const child of node.children) {
                if (selectorGroups.some((part) => matches(child, part))) {
                    results.push(child);
                }
                walk(child);
            }
        };
        walk(this);
        return results;
    }

    contains(node: MockDomNode): boolean {
        return this === node || this.children.some(child => child.contains(node));
    }

    querySelector(selector: string): MockDomNode | null {
        return this.findAll(selector)[0] ?? null;
    }

    querySelectorAll(selector: string): MockDomNode[] {
        return this.findAll(selector);
    }
}

class MockContainerEl extends MockDomNode {
    empty = jest.fn(() => {
        super.empty();
    });
}

class MockDocumentFragment extends MockDomNode {
    constructor() { super('fragment'); }
    get [Symbol.toStringTag]() { return 'DocumentFragment'; }
}

type MockToggleRecord = { value?: boolean; disabled?: boolean; onChange?: (value: boolean) => unknown };
type MockDropdownRecord = {
    value?: string;
    options: Array<{ value: string; text: string }>;
    onChange?: (value: string) => unknown;
};
type MockButtonRecord = { text?: string; disabled?: boolean; onClick?: () => unknown | Promise<unknown> };
type MockTextRecord = {
    value?: unknown;
    placeholder?: string;
    onChange?: (value: string) => unknown;
    setValueCalls: unknown[];
    inputEl?: HTMLInputElement & { addClass: (cls: string) => unknown };
};
type MockColorPickerRecord = {
    value?: string;
    onChange?: (value: string) => unknown;
    setValueCalls: unknown[];
};
type MockSettingRecord = {
    controlEl?: MockDomNode;
    descEl?: MockDomNode;
    name?: string;
    desc?: string;
    toggles: Array<MockToggleRecord>;
    dropdowns: Array<MockDropdownRecord>;
    buttons: Array<MockButtonRecord>;
    texts: Array<MockTextRecord>;
    colorPickers: Array<MockColorPickerRecord>;
};
type MockDebounceRecord = { calls: unknown[][]; cancelled: number; runs: number; pending: boolean; lastArgs?: unknown[] };
function getMockDebounceRecords(): MockDebounceRecord[] {
    const globalObj = globalThis as typeof globalThis & { __paDebounceRecords?: MockDebounceRecord[] };
    globalObj.__paDebounceRecords = globalObj.__paDebounceRecords ?? [];
    return globalObj.__paDebounceRecords;
}

function getMockSettingRecords(): MockSettingRecord[] {
    const globalObj = globalThis as typeof globalThis & { __paSettingRecords?: MockSettingRecord[] };
    globalObj.__paSettingRecords = globalObj.__paSettingRecords ?? [];
    return globalObj.__paSettingRecords;
}

function sourceScopeButton(record: MockSettingRecord): MockDomNode {
    const control = record.controlEl;
    const parent = control?.parentElement;
    if (!parent || !control) throw new Error('Missing scope row');
    const actions = parent.children[parent.children.indexOf(control) + 1];
    if (!actions?.classes.includes('pa-settings-source-scope-actions')) throw new Error('Missing scope save action');
    return actions.findAll('button')[0];
}

function settingsDetailPanel(container: MockDomNode, id: string): MockDomNode | undefined {
    return container.findAll('.pa-settings-detail-page__panel')
        .find((panel) => panel.attrs['data-settings-detail'] === id);
}

function settingsNav(container: MockDomNode, id: string, from?: string): MockDomNode {
    const origin = from ? settingsDetailPanel(container, from) : container.querySelector('.pa-settings-content');
    const nav = origin?.findAll('.pa-settings-nav').find(button => button.dataset.paDetail === id);
    if (!nav) throw new Error(`Missing ${id} entry in ${from ?? 'Settings home'}`);
    return nav;
}

function openSettingsPage(container: MockDomNode, id: string, from?: string) {
    settingsNav(container, id, from).onclick!();
    const panel = settingsDetailPanel(container, id)!;
    expect(panel.hidden).toBe(false);
    return panel;
}

function settingsBack(container: MockDomNode) {
    container.findAll('.pa-settings-detail-page__back')[0].onclick!();
}

function mountedExcludedFoldersInput(container: MockDomNode): MockTextRecord {
    const panel = settingsDetailPanel(container, 'source-scope')!;
    const controls = new Set(panel.findAll('div'));
    const rows = getMockSettingRecords().filter(row => row.name === pluginT('plugin.settings.dataBoundary.excludedFolders.name')
        && row.desc === pluginT('plugin.settings.dataBoundary.excludedFolders.desc')
        && row.controlEl && controls.has(row.controlEl));
    expect(rows).toHaveLength(1);
    return rows[0].texts[0];
}

async function settleSettingsCallbacks(): Promise<void> {
    for (let index = 0; index < 6; index += 1) await Promise.resolve();
}

function getMockModalInstances(): Array<{
    closed: boolean;
    close(): void;
    containerEl: { remove: jest.Mock };
    modalEl: { remove: jest.Mock };
}> {
    const globalObj = globalThis as typeof globalThis & {
        __paModalInstances?: Array<{
            closed: boolean;
            close(): void;
            containerEl: { remove: jest.Mock };
            modalEl: { remove: jest.Mock };
        }>;
    };
    globalObj.__paModalInstances = globalObj.__paModalInstances ?? [];
    return globalObj.__paModalInstances;
}

function installMockDocument() {
    const documentMock = {
        createElement: (tagName: string) => new MockDomNode(tagName),
        createDocumentFragment: () => new MockDocumentFragment(),
    };
    (globalThis as unknown as { document: unknown }).document = installObsidianDocumentHelpers(documentMock);
}

function makeMockApp() {
    return {
        secretStorage: {
            setSecret: jest.fn(),
            getSecret: jest.fn((_id: string): string | null => null),
            listSecrets: jest.fn(() => []),
        },
    };
}

function makePlugin(overrides: Partial<typeof DEFAULT_SETTINGS> = {}) {
    const plugin = {
        manifest: {
            version: '2.8.0',
        },
        settings: {
            ...DEFAULT_SETTINGS,
            localGraph: {
                ...DEFAULT_SETTINGS.localGraph,
            },
            colorGroups: DEFAULT_SETTINGS.colorGroups.map((group) => ({
                ...group,
                color: { ...group.color },
            })),
            quickCapture: { ...DEFAULT_SETTINGS.quickCapture },
            dataBoundary: {
                excludedFolders: [...DEFAULT_SETTINGS.dataBoundary.excludedFolders],
                excludedTags: [...DEFAULT_SETTINGS.dataBoundary.excludedTags],
                generatedNotePolicy: DEFAULT_SETTINGS.dataBoundary.generatedNotePolicy,
                providerDisclosureReasons: [...DEFAULT_SETTINGS.dataBoundary.providerDisclosureReasons],
                cleanupGroups: [...DEFAULT_SETTINGS.dataBoundary.cleanupGroups],
            },
            reviewQueue: {
                enabled: DEFAULT_SETTINGS.reviewQueue.enabled,
                items: DEFAULT_SETTINGS.reviewQueue.items.map((item) => ({ ...item })),
            },
            contextPager: { ...DEFAULT_SETTINGS.contextPager },
            savedInsights: {
                items: DEFAULT_SETTINGS.savedInsights.items.map((item) => ({
                    ...item,
                    sourceRefs: item.sourceRefs.map((ref) => ({ ...ref })),
                    whyShown: [...item.whyShown],
                    scope: {
                        ...item.scope,
                        paths: item.scope.paths ? [...item.scope.paths] : undefined,
                        tags: item.scope.tags ? [...item.scope.tags] : undefined,
                    },
                })),
            },
            memoryGovernance: {
                records: DEFAULT_SETTINGS.memoryGovernance.records.map((record) => ({
                    ...record,
                    scope: {
                        ...record.scope,
                        paths: record.scope.paths ? [...record.scope.paths] : undefined,
                        tags: record.scope.tags ? [...record.scope.tags] : undefined,
                    },
                    sourceRefs: record.sourceRefs.map((ref) => ({ ...ref })),
                })),
            },
            maintenanceReview: {
                ...DEFAULT_SETTINGS.maintenanceReview,
                actionLog: DEFAULT_SETTINGS.maintenanceReview.actionLog.map((entry) => ({
                    ...entry,
                    sourceRefs: entry.sourceRefs.map((ref) => ({
                        ...ref,
                        whyShown: ref.whyShown ? [...ref.whyShown] : undefined,
                    })),
                })),
            },
            memoryExtractionConsent: { ...DEFAULT_SETTINGS.memoryExtractionConsent },
            retrievalHabitProfile: {
                enabled: DEFAULT_SETTINGS.retrievalHabitProfile.enabled,
                state: {
                    aggregates: DEFAULT_SETTINGS.retrievalHabitProfile.state.aggregates.map((aggregate) => ({
                        ...aggregate,
                        counts: { ...aggregate.counts },
                    })),
                    ...(DEFAULT_SETTINGS.retrievalHabitProfile.state.clearedAt
                        ? { clearedAt: DEFAULT_SETTINGS.retrievalHabitProfile.state.clearedAt }
                        : {}),
                },
            },
            ...overrides,
        },
        saveSettings: jest.fn<() => Promise<void>>(async () => undefined),
        saveSettingsPermissions: jest.fn<(patch: SettingsPermissionPatch) => Promise<void>>(),
        setStatisticsSyncEnabled: jest.fn<(value: boolean) => Promise<void>>(),
        setTagStyleEnabled: jest.fn<(value: boolean) => Promise<void>>(),
        openGraphOptions: jest.fn(() => ({ close: jest.fn() })),
        openFeaturedImageOptions: jest.fn(() => ({ close: jest.fn() })),
        getImageGenerationConnection: jest.fn(() => null),
        saveGraphOptions: jest.fn(async () => undefined),
        applyGraphOptionsToOpenGraphs: jest.fn(async () => undefined),
        saveFeaturedImageDefaults: jest.fn(async (_patch: { featuredImagePath?: string }) => undefined),
        setMemoryAutoAcceptPaused: jest.fn(async (_paused: boolean) => undefined),
        clearTokenCache: jest.fn(),
        log: jest.fn(),
        memoryManager: {
            getStatusSnapshot: jest.fn<() => MemoryStatusSnapshot>(() => ({
                enabled: true, status: 'unknown', dirtyCount: 0, verificationPending: 0,
            })),
            getMaintenancePlan: jest.fn(async () => ({ reason: 'ready', action: 'none' })),
            getActivePreparationStatus: jest.fn(() => null),
            updateFromCommand: jest.fn(async () => undefined),
            prepareFromCommand: jest.fn(async () => undefined),
            scheduleReconcile: jest.fn(),
            scheduleAutoFlush: jest.fn(),
            cancelActivePreparation: jest.fn(),
        },
        cancelActiveMemoryPreparation: jest.fn(),
        updateMemoryStatusBar: jest.fn(async () => undefined),
        runManualMemoryAction: jest.fn(async (action: () => Promise<void>) => { await action(); }),
        vss: {
            resetLocalIndex: jest.fn(async () => undefined),
            cleanLegacyJsonCache: jest.fn(async () => undefined),
        },
        showTechnicalMemoryStatus: jest.fn(async () => undefined),
        getMemoryControlCenterSnapshot: jest.fn(async () => ({
            generatedAt: '2026-07-10T08:00:00.000Z',
            noteMemory: { enabled: false, status: 'disabled' },
            vaultInsights: { enabled: false, status: 'disabled' },
            profile: { enabled: false, status: 'disabled', itemCount: 0 },
            durable: { activeCount: 0, pausedCount: 0, staleCount: 0 },
            boundary: {
                vaultScoped: true,
                deviceLocalProven: false,
                explanationKey: 'plugin.settings.memoryControlCenter.boundary.compatibility',
            },
            items: [],
            degradedSources: [],
        })),
        getMemoryGovernanceUiMode: jest.fn<() => 'effect_based' | 'legacy_threshold' | 'unavailable'>(
            () => 'effect_based',
        ),
        getMemorySuppressionMarkerCount: jest.fn(() => 0),
        clearMemorySuppressionMarkers: jest.fn(async () => ({
            ok: true,
            message: 'Cleared 0 prevention markers for this vault.',
            clearedCount: 0,
        })),
        rollbackMemoryGovernance: jest.fn(async () => ({
            ok: true,
            message: 'Compatible Memory was restored for this vault.',
        })),
        getMemoryRollbackStatusMessage: jest.fn((reason?: string) => (
            reason === 'rollback_pending_operations'
                ? 'PA is still finishing another Memory change.'
                : 'A verified compatibility restore is not available now.'
        )),
        runMemoryControlCenterAction: jest.fn<(
            action: 'correct' | 'pause_use' | 'resume_use' | 'apply_device_wide'
                | 'limit_to_current_vault' | 'forget' | 'retry_forget' | 'undo_recent_change',
            targetId: string,
            summary?: string,
            options?: { expectedRevisionId?: string },
        ) => Promise<{ ok: boolean; message: string }>>(async () => ({
            ok: true,
            message: 'Memory updated.',
        })),
        finalizeMemoryGovernance: jest.fn(async (_confirmationToken: string) => ({
            ok: true,
            message: 'Device-only Memory setup is complete.',
        })),
        checkAndUpgradeMemoryGovernance: jest.fn(async () => ({ ok: false, message: 'Original sources are missing; nothing changed.' })),
        getMemoryFinalizationStatusMessage: jest.fn((reason?: string) => (
            reason === 'finalization_pending_operations'
                ? 'PA is still finishing another Memory change.'
                : 'Device-only setup is not ready yet.'
        )),
        canShowAiInsights: jest.fn(() => true),
        showAiInsights: jest.fn(),
        getAPITokenSecretId: jest.fn(() => 'pa-api-token-vault-test'),
        getConfiguredAPITokenSecret: jest.fn<() => string | null>(() => null),
        getImageAPITokenSecretId: jest.fn(() => 'pa-image-token-vault-test'),
        getConfiguredImageAPITokenSecret: jest.fn<() => string | null>(() => null),
        setImageAPITokenSecret: jest.fn(async (_value: string) => undefined),
        getAPITokenCacheState: jest.fn<() => 'unknown' | 'present' | 'missing'>(() => 'missing'),
        setAPITokenSecret: jest.fn(),
        notifyAIReadinessChanged: jest.fn(async () => undefined),
        statsManager: {
            setStatisticsSyncEnabled: jest.fn(async (_value: boolean) => undefined),
        },
    };
    plugin.saveSettingsPermissions.mockImplementation(async ({ retrievalHabitProfile, quickCapture, dataBoundary, ...scalar }) => {
        await plugin.saveSettings();
        Object.assign(plugin.settings, scalar);
        if (retrievalHabitProfile) Object.assign(plugin.settings.retrievalHabitProfile, retrievalHabitProfile);
        if (quickCapture) Object.assign(plugin.settings.quickCapture, quickCapture);
        if (dataBoundary) Object.assign(plugin.settings.dataBoundary, dataBoundary);
    });
    plugin.setStatisticsSyncEnabled.mockImplementation(async (value) => {
        await plugin.saveSettings();
        await plugin.statsManager.setStatisticsSyncEnabled(value);
        plugin.settings.statisticsSyncEnabled = value;
    });
    plugin.setTagStyleEnabled.mockImplementation(async value => {
        await plugin.saveSettings();
        plugin.settings.tagStyleEnabled = value;
    });
    const controller = {
        getAIConnections: () => plugin.settings.aiConnections,
        resolveAIConnection: (purpose: 'chat' | 'embedding' | 'image') =>
            resolveAIConnection(plugin.settings.aiConnections, purpose),
        getAIConnectionTokenState: () => 'unknown' as const,
        previewAIConnectionChatContextWindow: (connection: AIConnection, thinking?: boolean) => {
            const route = {
                connectionId: connection.id ?? '',
                endpoint: connection.endpoints?.chat ?? '',
                model: connection.models?.chat?.trim() ?? '',
                thinking: thinking ?? connection.options?.chat?.enableThinking === true,
            };
            return resolveChatContextWindow({
                route, manualTokens: manualChatContextWindowTokens(connection.contextWindowOverrides, route),
            });
        },
    };
    return Object.assign(plugin, { getAIConnectionsController: () => controller });
}

const localStorageValues = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
        clear: () => localStorageValues.clear(),
        getItem: (key: string) => localStorageValues.get(key) ?? null,
        removeItem: (key: string) => localStorageValues.delete(key),
        setItem: (key: string, value: string) => localStorageValues.set(key, value),
    },
});

beforeEach(() => {
    getMockSettingRecords().length = 0;
    getMockDebounceRecords().length = 0;
    localStorage.clear();
    delete (globalThis as typeof globalThis & { __paModalInstances?: unknown[] }).__paModalInstances;
    delete (globalThis as typeof globalThis & { __paModalOpenError?: unknown }).__paModalOpenError;
    delete (globalThis as typeof globalThis & { __paModalCloseError?: unknown }).__paModalCloseError;
    delete (globalThis as typeof globalThis & { __paToggleSetValueEmitsChange?: boolean }).__paToggleSetValueEmitsChange;
    installMockDocument();
});

describe('PA settings refresh', () => {
    it('tracks Settings visibility on the container owner document', () => {
        const plugin = makePlugin();
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const ownerClassList = {
            add: jest.fn(),
            remove: jest.fn(),
            contains: jest.fn(() => false),
        };
        const globalClassList = {
            add: jest.fn(),
            remove: jest.fn(),
        };
        const containerEl = new MockContainerEl('div');
        Object.assign(containerEl, {
            ownerDocument: { body: { classList: ownerClassList } },
        });
        Object.assign(document, { body: { classList: globalClassList } });
        tab.containerEl = containerEl as never;

        tab.display();
        tab.hide();

        expect(ownerClassList.add).toHaveBeenCalledWith('pa-settings-tab-open');
        expect(ownerClassList.remove).toHaveBeenCalledWith('pa-settings-tab-open');
        expect(globalClassList.add).not.toHaveBeenCalled();
        expect(globalClassList.remove).not.toHaveBeenCalled();
    });

    it('refreshes only the visible Pagelet section without rebuilding Settings or losing a source exclusion draft', () => {
        const plugin = makePlugin();
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const visibleClasses = new Set<string>();
        const containerEl = new MockContainerEl('div');
        Object.assign(containerEl, {
            ownerDocument: {
                body: {
                    classList: {
                        contains: (className: string) => visibleClasses.has(className),
                        add: (className: string) => visibleClasses.add(className),
                    },
                },
            },
        });
        tab.containerEl = containerEl as never;
        const display = jest.spyOn(tab, 'display');
        const openGroup = jest.spyOn(tab, 'openGroup').mockImplementation(() => undefined);

        expect(tab.refreshPageletSettingsIfVisible()).toBe(false);
        expect(display).not.toHaveBeenCalled();

        tab.display();
        const draft = mountedExcludedFoldersInput(containerEl);
        draft.onChange!('private/draft');
        display.mockClear();
        const internal = tab as unknown as { pageletPreferencesContainer: MockDomNode };
        const pageletContainer = internal.pageletPreferencesContainer;
        expect(tab.refreshPageletSettingsIfVisible()).toBe(true);
        expect(display).not.toHaveBeenCalled();
        expect(openGroup).not.toHaveBeenCalled();
        expect(internal.pageletPreferencesContainer).toBe(pageletContainer);
        const currentDraft = mountedExcludedFoldersInput(containerEl);
        expect(currentDraft).toBe(draft);
        expect(currentDraft.value).toBe('private/draft');
        expect(plugin.settings.dataBoundary.excludedFolders).not.toContain('private/draft');
        visibleClasses.clear();
        expect(tab.refreshPageletSettingsIfVisible()).toBe(false);
        visibleClasses.add('pa-settings-tab-open');
        pageletContainer.isConnected = false;
        expect(tab.refreshPageletSettingsIfVisible()).toBe(false);
    });
});

describe('Chat image management settings', () => {
    it.each([false, true])('opens embedded image management from Images (mobile: %s)', (mobile) => {
        const { Platform } = jest.requireMock('obsidian') as {
            Platform: { isDesktop: boolean; isMobile: boolean };
        };
        const previousPlatform = { ...Platform };
        Object.assign(Platform, { isDesktop: !mobile, isMobile: mobile });
        try {
            const images = { listAssets: jest.fn(async () => []) };
            const plugin = Object.assign(makePlugin(), { imageAssetService: images });
            const tab = new SettingTab(makeMockApp() as never, plugin as never);
            const container = new MockContainerEl('div');
            tab.containerEl = container as never;
            tab.display();

            expect(container.findAll('.pa-settings-content')[0].findAll('.pa-settings-nav')
                .some(nav => nav.dataset.paDetail === 'ghost')).toBe(!mobile);
            openSettingsPage(container, 'image-defaults');
            expect(images.listAssets).not.toHaveBeenCalled();
            openSettingsPage(container, 'chat-images', 'image-defaults');
            const detail = container.findAll('.pa-settings-detail-page')[0];
            expect(detail?.hidden).toBe(false);
            expect(detail?.findAll('.pa-chat-image-management')).toHaveLength(1);
            expect(images.listAssets).toHaveBeenCalledTimes(1);
            expect(plugin.saveSettings).not.toHaveBeenCalled();
            tab.hide();
            expect(detail?.findAll('.pa-chat-image-management')[0]?.children).toHaveLength(0);
        } finally {
            Object.assign(Platform, previousPlatform);
        }
    });

    it('reports unavailable image storage when it is missing at click time', () => {
        const { Notice } = jest.requireMock('obsidian') as { Notice: jest.Mock };
        Notice.mockClear();
        const plugin = Object.assign(makePlugin(), {
            imageAssetService: { listAssets: jest.fn() } as object | undefined,
        });
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const container = new MockContainerEl('div');
        tab.containerEl = container as never;
        tab.display();
        openSettingsPage(container, 'image-defaults');
        plugin.imageAssetService = undefined;
        openSettingsPage(container, 'chat-images', 'image-defaults');

        expect(container.findAll('.pa-chat-image-management')).toHaveLength(0);
        expect(container.findAll('p').some(node => node.textContent === pluginT('plugin.chat.images.operationFailed')))
            .toBe(true);
        expect(Notice).toHaveBeenCalledWith(pluginT('plugin.chat.images.operationFailed'));
        expect(plugin.saveSettings).not.toHaveBeenCalled();
    });
});

describe('Operations Agent settings compatibility', () => {
    it('ignores retired legacy audit controls without creating replacement settings', () => {
        expect(DEFAULT_SETTINGS).not.toHaveProperty('operationsAgentEnabled');
        const merged = mergeLoadedSettings({
            operationsAuditIncludeContent: true,
            operationsAuditRetentionDays: 90,
        });
        expect(merged).not.toHaveProperty('operationsAuditIncludeContent');
        expect(merged).not.toHaveProperty('operationsAuditRetentionDays');
    });

    it('renders the suggestion control without retired audit controls', () => {
        const plugin = makePlugin();
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        tab.containerEl = new MockContainerEl('div') as never;

        tab.display();

        const names = getMockSettingRecords().map((record) => record.name);
        expect(names).not.toContain('Save Chat and Pagelet suggestions to notes (Beta)');
        expect(names).toContain('Suggest saving useful conclusions');
        expect(names).not.toContain('Share anonymous capability usage');
        expect(names).not.toContain('Include note content in write audit');
        expect(names).not.toContain('Write audit retention');
    });
});

describe('PA Agent builtin WebSearch settings', () => {
    it('keeps legacy WebSearch off and the optional policy model unset by default', () => {
        expect(DEFAULT_SETTINGS.webSearchEnabled).toBe(false);
        expect(DEFAULT_SETTINGS.policyModelName).toBe('');
        expect(DEFAULT_SETTINGS).not.toHaveProperty('qwenWebSearchEnabled');
    });

    it.each(['dashscope-cn', 'custom'] as const)('offers Qwen options only in a DashScope connection editor (%s)', async providerId => {
        const connection = { ...createConnectionDefaults(providerId), id: 'work', name: 'Work', secretRef: 'work-key', revision: 0,
            options: { chat: { webSearchEnabled: true, enableThinking: true } } };
        const aiConnections: AIConnectionsSettings = {
            schemaVersion: 1, connections: [connection], defaultConnectionId: 'work',
            bindings: { chat: { mode: 'inherit' }, embedding: { mode: 'inherit' }, image: { mode: 'inherit' } },
            memorySelection: { revision: 'saved', cause: 'configuration-change' }, migrationVersion: 1,
        };
        const plugin = Object.assign(makePlugin({ aiConnections }), { memoryManager: null, vss: null });
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const container = new MockContainerEl('div');
        tab.containerEl = container as never;
        tab.display();
        tab.openAIDetail('default');
        Object.assign(container.findAll('.pa-ai-connections')[0], { ownerDocument: document });
        const edit = getMockSettingRecords().find(row => row.name === 'Work')!.buttons[0];
        await edit.onClick!();
        const rows = getMockSettingRecords();
        expect(rows.some(row => row.name === pluginT('plugin.settings.connections.policyModel'))).toBe(true);
        const option = (key: 'webSearchEnabled' | 'enableThinking') =>
            rows.find(row => row.name === pluginT(`plugin.settings.connections.${key}`))?.toggles[0];
        if (providerId === 'custom') {
            expect(option('webSearchEnabled')).toBeUndefined();
            expect(option('enableThinking')).toBeUndefined();
        } else {
            expect(option('webSearchEnabled')).toMatchObject({ value: true, disabled: false });
            expect(option('enableThinking')).toMatchObject({ value: true, disabled: false });
        }
    });
});

describe('simple settings canonicalization', () => {
    it.each([undefined, false, true, 'true', 1, null])('keeps tag styling opt-in for persisted value %p', value => {
        expect(DEFAULT_SETTINGS.tagStyleEnabled).toBe(false);
        expect(mergeLoadedSettings({ tagStyleEnabled: value }).tagStyleEnabled).toBe(value === true);
    });

    it.each([true, false])('synchronizes the tag toggle after a pending save succeeds=%p', async succeeds => {
        const plugin = makePlugin();
        let resolveSave!: () => void;
        let rejectSave!: (reason: unknown) => void;
        plugin.saveSettings.mockImplementationOnce(() => new Promise<void>((resolve, reject) => {
            resolveSave = resolve;
            rejectSave = reject;
        }));
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        tab.containerEl = new MockContainerEl('div') as never;
        const control = () => [...getMockSettingRecords()].reverse()
            .find(row => row.name === pluginT('plugin.settings.tagAppearance.name'))!.toggles[0];
        tab.display();
        const saving = control().onChange!(true);
        expect(control()).toMatchObject({ value: false, disabled: true });
        tab.hide();
        tab.display();
        expect(control()).toMatchObject({ value: false, disabled: true });
        if (succeeds) resolveSave();
        else rejectSave(new Error('disk unavailable'));
        await saving;
        expect(control()).toMatchObject({ value: succeeds, disabled: false });
        expect(plugin.setTagStyleEnabled).toHaveBeenCalledTimes(1);
    });

    it.each([true, false, 'invalid'])('ignores retired switches with value %p', (value) => {
        const loaded = {
            memoryAutoCheckBeforeChat: value, skillContextEnabled: value, enabledSkillIds: [], operationsAgentEnabled: value,
            shareAnonymousCapabilityUsage: value,
            pagelet: { preloadEnabled: value, deepDiscoverEnabled: value },
            weeklyReview: { enabled: value, preparedReviewEnabled: value },
            maintenanceReview: { weeklyScanEnabled: value },
        };
        const merged = mergeLoadedSettings(loaded);
        expect(merged).toEqual(mergeLoadedSettings({}));
        expect(hasDeprecatedSimpleSettingsFields(merged)).toBe(false);
        expect(merged.pagelet.backgroundDiscoveryEnabled).toBe(true);
    });

    it('strips only exact retired keys without mutating or normalizing unrelated state', () => {
        const raw = {
            memoryAutoCheckBeforeChat: false, skillContextEnabled: false, enabledSkillIds: [], operationsAgentEnabled: false,
            shareAnonymousCapabilityUsage: true,
            quietRecall: { enabled: false, bubbleNudgesEnabled: true, quietRecallMode: 'on' },
            enableMetadataUpdating: true,
            metadatas: [{ key: 'modify', value: 'invalid', t: 'string' }],
            metadataExcludePath: ['legacy/'],
            localGraph: { depth: 3, type: 'legacy-tab', resizeStyle: { width: 2400, height: 300 } },
            pagelet: {
                preloadEnabled: false, deepDiscoverEnabled: false, ribbonPosition: 'hidden',
                preloadInterval: 42, preloadPerHourCap: 1, preloadPerDayCap: 1,
                preloadTokenBudget: { input: 1000, output: 500 },
                scopeRecapPreparationEnabled: true,
                scopeRecapBackgroundAuthorization: 'authorized-v1',
                scopeRecapAuthorizationContextId: 'legacy-context',
                scopeRecapHighValueHints: true, quietRecallMode: 'on',
                quietRecallExplained: true, quietAcknowledged: true,
                backgroundDiscoveryEnabled: false, proactiveHints: false,
                scopeRecapNudgeSuppressions: [{ fingerprint: 'keep-suppression', shownAt: 123 }],
                quietRecallLastAcceptedCount: 3,
            },
            weeklyReview: { enabled: false, preparedReviewEnabled: true, history: ['keep-weekly-data'] },
            maintenanceReview: { weeklyScanEnabled: true, actionLog: [{ id: 'keep-history' }], futureField: 'keep' },
            memoryExtractionConsent: { state: 'paused', version: 1 },
            memoryExtractionEnabled: false, memoryAutoAcceptPaused: true,
            dataBoundary: { excludedFolders: ['private'] }, customFutureField: 'keep',
        };
        const expected = {
            localGraph: { depth: 3, type: 'legacy-tab' },
            pagelet: {
                backgroundDiscoveryEnabled: false, proactiveHints: false,
                scopeRecapNudgeSuppressions: raw.pagelet.scopeRecapNudgeSuppressions,
                quietRecallLastAcceptedCount: 3,
            },
            weeklyReview: { history: raw.weeklyReview.history },
            maintenanceReview: { actionLog: raw.maintenanceReview.actionLog, futureField: 'keep' },
            memoryExtractionConsent: raw.memoryExtractionConsent,
            memoryExtractionEnabled: false, memoryAutoAcceptPaused: true,
            dataBoundary: raw.dataBoundary, customFutureField: 'keep',
        };
        const canonical = omitDeprecatedSimpleSettingsFields(raw);
        expect(canonical).toEqual(expected);
        expect(omitDeprecatedSimpleSettingsFields(canonical)).toEqual(expected);
        expect(raw.pagelet.preloadEnabled).toBe(false);
        expect(raw.pagelet.ribbonPosition).toBe('hidden');
        expect(raw.quietRecall.quietRecallMode).toBe('on');
        expect(raw.metadatas).toHaveLength(1);
        expect(raw.weeklyReview.enabled).toBe(false);
        expect(raw.maintenanceReview.weeklyScanEnabled).toBe(true);
        expect(hasDeprecatedSimpleSettingsFields(raw)).toBe(true);
        expect(hasDeprecatedSimpleSettingsFields(canonical)).toBe(false);
        const merged = mergeLoadedSettings(raw);
        expect(merged.pagelet.backgroundDiscoveryEnabled).toBe(false);
        expect(merged.pagelet.scopeRecapNudgeSuppressions).toEqual([{ fingerprint: 'keep-suppression', shownAt: 123 }]);
        expect(merged.pagelet.quietRecallLastAcceptedCount).toBe(3);
    });

    it('does not expose switches for necessary guides or Memory readiness', () => {
        const plugin = makePlugin();
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const container = new MockContainerEl('div');
        tab.containerEl = container as never;
        tab.display();
        expect(container.findAll('.pa-settings-skill-picker')).toHaveLength(0);
        expect(getMockSettingRecords().some((record) => record.name === 'Enabled skill guides')).toBe(false);
        expect(DEFAULT_SETTINGS).not.toHaveProperty('memoryAutoCheckBeforeChat');
        expect(DEFAULT_SETTINGS).not.toHaveProperty('skillContextEnabled');
        expect(DEFAULT_SETTINGS).not.toHaveProperty('enabledSkillIds');
    });
});

describe('Phase 1 refactor invariants', () => {
    it('opens graph defaults as an internal Settings detail without opening the command modal', () => {
        const plugin = makePlugin({ enableGraphColors: true });
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const container = new MockContainerEl('div');
        const scrollTo = jest.fn();
        const scrollRoot = {
            scrollTo,
            scrollTop: 240,
            addEventListener: jest.fn(),
            removeEventListener: jest.fn(),
            getBoundingClientRect: jest.fn(() => ({ top: 0 })),
        };
        Object.assign(container, { closest: () => scrollRoot });
        tab.containerEl = container as never;

        tab.display();

        expect(getMockSettingRecords().some((row) => row.colorPickers.length > 0)).toBe(false);
        const graph = settingsNav(container, 'graph-options');
        expect(plugin.openGraphOptions).not.toHaveBeenCalled();
        graph.onclick!();
        const detail = container.findAll('.pa-settings-detail-page')[0];
        expect(detail?.hidden).toBe(false);
        expect(detail?.findAll('.pa-graph-options')).toHaveLength(1);
        expect(plugin.openGraphOptions).not.toHaveBeenCalled();
        expect(plugin.saveSettings).not.toHaveBeenCalled();
        expect(container.findAll('.pa-settings-detail-page__back')[0]?.focus).toHaveBeenCalledTimes(1);
        expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'auto' });

        const depth = detail?.findAll('input')[0];
        depth.value = '4';
        (depth as unknown as { oninput?: () => void }).oninput?.();
        container.dispatchEvent({ type: 'keydown', key: 'Escape', target: depth, preventDefault: () => undefined });
        expect(detail?.hidden).toBe(false);
        scrollRoot.scrollTop = 510;
        container.dispatchEvent({ type: 'keydown', key: 'Escape', target: container, preventDefault: () => undefined });
        expect(detail?.hidden).toBe(true);
        expect(scrollTo).toHaveBeenLastCalledWith({ top: 240, behavior: 'auto' });
        (container.findAll('.pa-settings-detail-page__back')[0] as unknown as { onclick?: () => void }).onclick?.();
        expect(container.findAll('.pa-settings-layout')[0]?.hidden).toBe(false);
        expect(detail?.hidden).toBe(true);
        expect(depth.value).toBe('4');
        graph.onclick!();
        expect(detail?.hidden).toBe(false);
        expect(detail?.findAll('input')[0]?.value).toBe('4');
    });

    it('preserves AI and image entries when opening Memory recovery without persistence', () => {
        const plugin = makePlugin();
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const container = new MockContainerEl('div');
        tab.containerEl = container as never;
        tab.display();
        const connection = settingsNav(container, 'ai-connections');
        const image = settingsNav(container, 'image-defaults');
        const display = jest.spyOn(tab, 'display');

        tab.openGroup('memory-personalization', 'memory-data-recovery');

        expect(display).not.toHaveBeenCalled();
        expect(plugin.saveSettings).not.toHaveBeenCalled();
        expect(plugin.settings.showAdvancedMemoryControls).toBe(false);
        expect(settingsNav(container, 'ai-connections')).toBe(connection);
        expect(settingsNav(container, 'image-defaults')).toBe(image);
    });
});

describe('safeParseInt', () => {
    it('returns the parsed value when valid and at or above min', () => {
        expect(safeParseInt('5', 99, 1)).toBe(5);
        expect(safeParseInt('1', 99, 1)).toBe(1);
        expect(safeParseInt('500', 100, 1)).toBe(500);
    });

    it('falls back when input is empty or non-numeric', () => {
        expect(safeParseInt('', 7, 1)).toBe(7);
        expect(safeParseInt('abc', 7, 1)).toBe(7);
        expect(safeParseInt('  ', 7, 1)).toBe(7);
    });

    it('falls back when value is below min', () => {
        expect(safeParseInt('0', 5, 1)).toBe(5);
        expect(safeParseInt('-1', 5, 1)).toBe(5);
        expect(safeParseInt('-100', 5, 1)).toBe(5);
    });

    it('accepts zero when min allows it', () => {
        expect(safeParseInt('0', 5, 0)).toBe(0);
    });

    it('parses with radix 10 — leading-zero strings are decimal, not octal', () => {
        // Pre-ES5 parseInt would have read "010" as octal 8. parseInt(value, 10)
        // makes the radix explicit; this test pins that contract so a future
        // refactor cannot silently revert to radix-inference.
        expect(safeParseInt('010', 99, 0)).toBe(10);
        expect(safeParseInt('0100', 99, 0)).toBe(100);
    });

    it('does not interpret 0x prefix as hexadecimal', () => {
        // Without an explicit radix, parseInt('0x10') would return 16. With
        // radix 10, parseInt stops at the "x" and yields 0 (leading "0"). The
        // important contract is that 0x10 is *never* read as 16. With min=1
        // the 0 is below min and the fallback wins; with min=0 it returns 0.
        expect(safeParseInt('0x10', 7, 1)).toBe(7);
        expect(safeParseInt('0x10', 7, 0)).toBe(0);
    });

    it('clamps values to max when provided', () => {
        expect(safeParseInt('500', 7, 1, 100)).toBe(100);
        expect(safeParseInt('42', 7, 1, 100)).toBe(42);
    });
});

describe('mergeLoadedSettings (Phase 2 deep merge)', () => {
    it('keeps retrieval optimization flags absent by default and preserves explicit internal overrides only', () => {
        expect(DEFAULT_SETTINGS.retrievalOptimizationFlags).toBeUndefined();
        const mergedDefaults = mergeLoadedSettings({});
        expect(mergedDefaults.retrievalOptimizationFlags).toBeUndefined();
        expect(JSON.parse(JSON.stringify(mergedDefaults))).not.toHaveProperty('retrievalOptimizationFlags');
        expect(mergeLoadedSettings({
            retrievalOptimizationFlags: {
                lexicalProfile: true,
                strictReranker: false,
                graphPpr: 'invalid',
            },
        }).retrievalOptimizationFlags).toEqual({
            lexicalProfile: true,
            strictReranker: false,
            graphPpr: undefined,
            relaxedRecovery: undefined,
        });
        expect(JSON.parse(JSON.stringify(mergeLoadedSettings({
            retrievalOptimizationFlags: {
                strictReranker: false,
            },
        }))).retrievalOptimizationFlags).toEqual({
            strictReranker: false,
        });
        expect(mergeLoadedSettings({ retrievalOptimizationFlags: 'invalid' }).retrievalOptimizationFlags).toBeUndefined();
    });

    it('defaults automatic Memory to active and normalizes the pause control', () => {
        expect((DEFAULT_SETTINGS as unknown as Record<string, unknown>).memoryAutoAcceptPaused).toBe(false);
        expect((mergeLoadedSettings({ memoryAutoAcceptPaused: true }) as unknown as Record<string, unknown>)
            .memoryAutoAcceptPaused).toBe(true);
        expect((mergeLoadedSettings({ memoryAutoAcceptPaused: 'corrupted' }) as unknown as Record<string, unknown>)
            .memoryAutoAcceptPaused).toBe(false);
    });

    it('accepts only non-negative safe integer Memory confirmation counts', () => {
        expect(mergeLoadedSettings({ confirmedMemoryCount: 30 }).confirmedMemoryCount).toBe(30);
        for (const value of ['30', -1, 1.5, Number.POSITIVE_INFINITY, Number.NaN]) {
            expect(mergeLoadedSettings({ confirmedMemoryCount: value }).confirmedMemoryCount).toBe(0);
        }
    });

    it('returns DEFAULT_SETTINGS when data.json is empty or missing', () => {
        expect(mergeLoadedSettings(undefined).localGraph).toEqual(DEFAULT_SETTINGS.localGraph);
        expect(mergeLoadedSettings(null).localGraph).toEqual(DEFAULT_SETTINGS.localGraph);
        const empty = mergeLoadedSettings({});
        expect(empty.localGraph).toEqual(DEFAULT_SETTINGS.localGraph);
        expect(empty.featuredImageModel).toBe('wan2.7-image');
    });

    it('preserves localGraph defaults when only one nested field is set', () => {
        const merged = mergeLoadedSettings({ localGraph: { depth: 9 } });
        expect(merged.localGraph.depth).toBe(9);
        expect(merged.localGraph.showTags).toBe(DEFAULT_SETTINGS.localGraph.showTags);
        expect(merged.localGraph.showAttach).toBe(DEFAULT_SETTINGS.localGraph.showAttach);
        expect(merged.localGraph.showNeighbor).toBe(DEFAULT_SETTINGS.localGraph.showNeighbor);
        expect(merged.localGraph.collapse).toBe(DEFAULT_SETTINGS.localGraph.collapse);
        expect(merged.localGraph.autoColors).toBe(DEFAULT_SETTINGS.localGraph.autoColors);
        expect(merged.localGraph).not.toHaveProperty('resizeStyle');
    });

    it('ignores retired graph dimensions while preserving other legal values', () => {
        const merged = mergeLoadedSettings({
            localGraph: { resizeStyle: { width: 800 }, depth: 4 },
        });
        expect(merged.localGraph).not.toHaveProperty('resizeStyle');
        expect(merged.localGraph.depth).toBe(4);
    });

    it('keeps top-level overrides (debug, etc.)', () => {
        const merged = mergeLoadedSettings({ debug: true });
        expect(merged.debug).toBe(true);
    });

    it('routes persisted Pagelet diagnostics through the content-free normalizer', () => {
        const merged = mergeLoadedSettings({
            pagelet: {
                scopeRecapLastAttempt: {
                    attemptedAt: '2026-07-18T08:30:00.000Z',
                    outcome: 'success',
                    scope: { kind: 'folder', label: 'Private project' },
                    sourceSnapshotId: 'scope-snapshot',
                    dataBoundarySnapshotId: 'boundary-snapshot',
                    providerCallMade: true,
                    includedSourceCount: 2,
                    summary: 'private generated summary',
                },
                quietRecallLastDiagnostics: { roundId: 'incomplete' },
                quietRecallLastAcceptedCount: '2',
            },
        });

        expect(merged.pagelet.scopeRecapLastAttempt).toEqual({
            attemptedAt: '2026-07-18T08:30:00.000Z',
            outcome: 'success',
            scope: { kind: 'folder' },
            sourceSnapshotId: 'scope-snapshot',
            dataBoundarySnapshotId: 'boundary-snapshot',
            providerCallMade: true,
            includedSourceCount: 2,
        });
        expect(merged.pagelet.quietRecallLastDiagnostics).toBeNull();
        expect(merged.pagelet.quietRecallLastAcceptedCount).toBe(0);
        expect(JSON.stringify(merged.pagelet.scopeRecapLastAttempt)).not.toContain('private');
    });

    it('treats arrays as opaque user values (no element-level merge)', () => {
        const merged = mergeLoadedSettings({ colorGroups: [] });
        expect(merged.colorGroups).toEqual([]);
    });

    it('falls back to defaults when array-backed settings are malformed', () => {
        const merged = mergeLoadedSettings({ colorGroups: 'corrupted' as unknown });
        expect(merged.colorGroups).toEqual(DEFAULT_SETTINGS.colorGroups);
    });

    it('adopts default learning without inventing confirmation', () => {
        const merged = mergeLoadedSettings({
            memoryExtractionEnabled: true,
        });
        expect(merged.memoryExtractionEnabled).toBe(true);
        expect(merged.memoryExtractionConsent.state).toBe("unconfirmed");
        expect(merged.memoryExtractionConsent.confirmedAt).toBeUndefined();
    });

    it('preserves memoryExtractionEnabled when consent is confirmed', () => {
        const merged = mergeLoadedSettings({
            memoryExtractionEnabled: true,
            memoryExtractionConsent: {
                state: "confirmed",
                version: 1,
                confirmedAt: "2026-07-01T00:00:00.000Z",
            },
        });
        expect(merged.memoryExtractionEnabled).toBe(true);
        expect(merged.memoryExtractionConsent.state).toBe("confirmed");
    });

    it('uses the mock license tier regardless of persisted licenseTier data', () => {
        expect(DEFAULT_SETTINGS.licenseTier).toBe(MOCK_LICENSE_TIER);
        expect(mergeLoadedSettings({}).licenseTier).toBe(MOCK_LICENSE_TIER);
        expect(mergeLoadedSettings({ licenseTier: 'free' }).licenseTier).toBe(MOCK_LICENSE_TIER);
        expect(mergeLoadedSettings({ licenseTier: 'trial' }).licenseTier).toBe(MOCK_LICENSE_TIER);
    });
});

describe('Phase 2 P0 data integrity', () => {
    it('renders linked descriptions in a separate Settings window', () => {
        const ForeignDocumentFragment = runInNewContext(`
            (class DocumentFragment extends Base {
                constructor() { super('fragment'); }
                get [Symbol.toStringTag]() { return 'DocumentFragment'; }
            })
        `, { Base: MockDomNode }) as new () => MockDomNode;
        const foreignFragment = new ForeignDocumentFragment();
        expect(foreignFragment).not.toBeInstanceOf(MockDocumentFragment);
        expect(mockStringifyText(foreignFragment)).toBe('[object DocumentFragment]');
        const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'activeDocument');
        Object.defineProperty(globalThis, 'activeDocument', {
            configurable: true,
            value: installObsidianDocumentHelpers({
                createElement: (tagName: string) => new MockDomNode(tagName),
                createDocumentFragment: () => new ForeignDocumentFragment(),
            }),
        });
        try {
            const plugin = makePlugin();
            const tab = new SettingTab(makeMockApp() as never, plugin as never);
            tab.containerEl = new MockContainerEl('div') as never;
            tab.display();

            const records = getMockSettingRecords();
            for (const name of [
                pluginT('plugin.settings.record.fileFormat.name'),
            ]) {
                const row = records.find((record) => record.name === name)!;
                expect(row.desc).not.toContain('[object DocumentFragment]');
                const link = row.descEl?.querySelector('p')?.querySelector('a');
                expect(link?.href).toBe('https://momentjs.com/docs/#/displaying/format/');
                expect(link && mockDomTextContent(link)).toBeTruthy();
            }
            expect(records.some((record) => record.name?.includes('[object DocumentFragment]'))).toBe(false);
            expect(plugin.saveSettings).not.toHaveBeenCalled();
        } finally {
            if (originalDocument) Object.defineProperty(globalThis, 'activeDocument', originalDocument);
            else Reflect.deleteProperty(globalThis, 'activeDocument');
        }
    });

});

function setMockConfirmDecision(decision: boolean | undefined) {
    const globalObj = globalThis as typeof globalThis & { __paConfirmDecision?: boolean };
    if (decision === undefined) {
        delete globalObj.__paConfirmDecision;
    } else {
        globalObj.__paConfirmDecision = decision;
    }
}

describe('isFreshInstall', () => {
    it('treats null and undefined as fresh installs', () => {
        expect(isFreshInstall(null)).toBe(true);
        expect(isFreshInstall(undefined)).toBe(true);
    });

    it('treats an empty object as a fresh install', () => {
        expect(isFreshInstall({})).toBe(true);
    });

    it('treats any persisted field as not a fresh install', () => {
        expect(isFreshInstall({ aiProvider: 'qwen' })).toBe(false);
        expect(isFreshInstall({ debug: false })).toBe(false);
    });

    it('treats non-object input as not fresh', () => {
        // Defensive: a corrupted data.json that returns a primitive should not
        // silently nuke the user's config by being labelled "fresh".
        expect(isFreshInstall('garbage')).toBe(false);
        expect(isFreshInstall(42)).toBe(false);
    });

    it('rejects arrays even when empty', () => {
        // A persisted [] is malformed, not absent — treating it as fresh
        // would let the loader run with no migration signal at all.
        expect(isFreshInstall([])).toBe(false);
        expect(isFreshInstall([{ aiProvider: 'qwen' }])).toBe(false);
    });
});

describe('isLegacyV1Install', () => {
    it('returns true only for non-empty objects missing aiProvider', () => {
        // Legacy v1.x persisted data without an aiProvider field.
        expect(isLegacyV1Install({ debug: false, modelName: 'qwen-plus' })).toBe(true);
    });

    it('returns false for fresh installs (null, undefined, empty object)', () => {
        expect(isLegacyV1Install(null)).toBe(false);
        expect(isLegacyV1Install(undefined)).toBe(false);
        expect(isLegacyV1Install({})).toBe(false);
    });

    it('returns false when aiProvider is set (any value, including empty string)', () => {
        // Empty string means "user cleared their provider via the new chooser",
        // not "legacy install" — must not re-trigger the qwen migration.
        expect(isLegacyV1Install({ aiProvider: '' })).toBe(false);
        expect(isLegacyV1Install({ aiProvider: 'qwen' })).toBe(false);
        expect(isLegacyV1Install({ aiProvider: 'openai' })).toBe(false);
    });

    it('returns false for arrays and primitives', () => {
        expect(isLegacyV1Install([])).toBe(false);
        expect(isLegacyV1Install([{ debug: false }])).toBe(false);
        expect(isLegacyV1Install('garbage')).toBe(false);
        expect(isLegacyV1Install(42)).toBe(false);
    });
});

describe('PROVIDER_PRESETS catalog', () => {
    it('exposes qwen, qwen-intl, openai, and custom entries', () => {
        expect(Object.keys(PROVIDER_PRESETS).sort()).toEqual(
            ['custom', 'openai', 'qwen', 'qwen-intl'].sort(),
        );
    });

    it('uses gpt-6.1-terra as the OpenAI default chat model', () => {
        expect(PROVIDER_PRESETS.openai.chatModelName).toBe('gpt-6.1-terra');
        expect(PROVIDER_PRESETS.openai.embeddingModelName).toBe('text-embedding-3-small');
    });

    it('uses qwen3.6-plus as the Qwen default chat model', () => {
        expect(DEFAULT_SETTINGS.chatModelName).toBe('qwen3.6-plus');
        expect(PROVIDER_PRESETS.qwen.chatModelName).toBe('qwen3.6-plus');
        expect(PROVIDER_PRESETS['qwen-intl'].chatModelName).toBe('qwen3.6-plus');
    });

    it('maps qwen-intl to a different baseURL but same runtime provider', () => {
        expect(PROVIDER_PRESETS['qwen-intl'].runtimeProvider).toBe('qwen');
        expect(PROVIDER_PRESETS['qwen-intl'].baseURL).not.toBe(PROVIDER_PRESETS.qwen.baseURL);
    });

    it('keeps the custom preset blank so it does not overwrite user values', () => {
        expect(PROVIDER_PRESETS.custom.baseURL).toBe('');
        expect(PROVIDER_PRESETS.custom.chatModelName).toBe('');
        expect(PROVIDER_PRESETS.custom.embeddingModelName).toBe('');
    });
});

describe('Phase 3 IA reorder + provider UX', () => {
    beforeEach(() => {
        setMockConfirmDecision(undefined);
        (confirmUserAction as jest.Mock).mockClear();
    });

    it.each([null, '{"ai-provider":true,"features":false,"appearance":true}', '{'])(
        'renders the same five sections regardless of old collapse preferences (%p)', stored => {
            if (stored !== null) localStorage.setItem('pa-settings-collapsed', stored);
            const app = makeMockApp();
            const plugin = makePlugin();
            const tab = new SettingTab(app as never, plugin as never);
            const container = new MockContainerEl('div');
            tab.containerEl = container as never;
            tab.display();

            const home = container.querySelector('.pa-settings-content')!;
            const groups = home.findAll('.pa-settings-group');
            expect(groups.map(group => group.attrs.id)).toEqual([
                'pa-settings-group-ai-memory', 'pa-settings-group-capture-content', 'pa-settings-group-appearance-tools',
                'pa-settings-group-sync-publishing', 'pa-settings-group-advanced',
            ]);
            expect(groups.every(group => group.tagName === 'section' && group.findAll('h2').length === 1)).toBe(true);
            expect(home.findAll('details, summary, .pa-settings-toc, .pa-settings-jump')).toHaveLength(0);
            expect(groups.map(group => group.findAll('.pa-settings-nav').map(nav => nav.dataset.paDetail))).toEqual([
                ['ai-connections', 'memory', 'pagelet', 'source-scope'],
                ['capture', 'image-defaults'], ['graph-options', 'statistics'], ['membase', 'ghost'], ['about-legal'],
            ]);
            for (const nav of home.findAll('.pa-settings-nav')) {
                expect(nav.tagName).toBe('button');
                expect(nav.type).toBe('button');
                expect(nav.findAll('.pa-settings-nav__name')).toHaveLength(1);
                expect(nav.findAll('.pa-settings-nav__desc')).toHaveLength(1);
                expect(nav.findAll('.pa-settings-open-icon')).toHaveLength(1);
            }
            const controls = new Set(home.findAll('div'));
            expect(getMockSettingRecords().filter(row => row.controlEl && controls.has(row.controlEl))
                .flatMap(row => row.toggles)).toHaveLength(3);
            expect(container.findAll('.pa-settings-detail-page')[0].hidden).toBe(true);
            expect(localStorage.getItem('pa-settings-collapsed')).toBe(stored);
            expect(plugin.saveSettings).not.toHaveBeenCalled();
            expect(plugin.saveSettingsPermissions).not.toHaveBeenCalled();
            expect(app.secretStorage.getSecret).not.toHaveBeenCalled();
            expect(plugin.memoryManager.getMaintenancePlan).not.toHaveBeenCalled();
            expect(plugin.memoryManager.prepareFromCommand).not.toHaveBeenCalled();
            expect(plugin.memoryManager.updateFromCommand).not.toHaveBeenCalled();
        },
    );

    it.each([
        ['memory-personalization', 'memory-management'],
        ['appearance', 'capture'],
        ['features', 'pagelet'],
        ['data-privacy', 'source-scope'],
    ])('routes legacy %s links to %s before display', (legacy, id) => {
        const tab = new SettingTab(makeMockApp() as never, makePlugin() as never);
        const container = new MockContainerEl('div');
        tab.containerEl = container as never;
        tab.openGroup(legacy);
        tab.display();
        expect(container.findAll('.pa-settings-detail-page')[0].hidden).toBe(false);
        expect(settingsDetailPanel(container, id)?.hidden).toBe(false);
        if (legacy === 'appearance') {
            expect(container.querySelector('#pa-settings-save-format')?.focus).toHaveBeenCalled();
        }
        settingsBack(container);
        expect(container.findAll('.pa-settings-layout')[0].hidden).toBe(false);
    });

    it.each(['before display', 'before snapshot', 'after snapshot'])('opens Memory recovery %s and expands every ancestor', async (timing) => {
        const plugin = makePlugin();
        const snapshot = await plugin.getMemoryControlCenterSnapshot();
        plugin.getMemoryControlCenterSnapshot.mockClear();
        let resolveSnapshot!: (value: typeof snapshot) => void;
        plugin.getMemoryControlCenterSnapshot.mockImplementationOnce(() => new Promise((resolve) => { resolveSnapshot = resolve; }));
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const container = new MockContainerEl('div');
        tab.containerEl = container as never;
        if (timing === 'before display') tab.openGroup('memory-personalization', 'memory-data-recovery');
        tab.display();
        if (timing === 'before snapshot') tab.openGroup('memory-personalization', 'memory-data-recovery');
        expect(container.findAll('.pa-memory-control-center__recovery')).toHaveLength(0);
        resolveSnapshot(snapshot);
        await Promise.resolve();
        await Promise.resolve();
        if (timing === 'after snapshot') tab.openGroup('memory-personalization', 'memory-data-recovery');
        const target = container.findAll('.pa-memory-control-center__recovery')[0];
        expect(target).toBeDefined();
        for (let ancestor: MockDomNode | null = target; ancestor; ancestor = ancestor.parentElement) {
            if (ancestor.tagName === 'details') expect(ancestor.open).toBe(true);
        }
        expect(target.classes).toContain('pa-memory-control-center__item--targeted');
        expect(target.focus).toHaveBeenCalledWith({ preventScroll: true });
        expect(plugin.getMemoryControlCenterSnapshot).toHaveBeenCalledTimes(1);
    });

    it('consumes a missing async target and focuses the Memory management heading', async () => {
        const tab = new SettingTab(makeMockApp() as never, makePlugin() as never);
        const container = new MockContainerEl('div');
        tab.containerEl = container as never;
        tab.openGroup('memory-personalization', 'missing-claim-id');
        tab.display();
        await Promise.resolve();
        await Promise.resolve();
        expect((tab as unknown as { pendingMemoryControlCenterTargetId: unknown }).pendingMemoryControlCenterTargetId).toBeNull();
        expect(settingsDetailPanel(container, 'memory-management')?.hidden).toBe(false);
        expect(container.querySelector('.pa-settings-detail-page__header')?.querySelector('h2')?.focus)
            .toHaveBeenCalledWith({ preventScroll: true });
    });

    it.each([true, false])('keeps missing-target fallback as the final scroll destination when snapshot resolves before replay: %p', async (snapshotBeforeReplay) => {
        const plugin = makePlugin();
        const snapshot = await plugin.getMemoryControlCenterSnapshot();
        plugin.getMemoryControlCenterSnapshot.mockClear();
        let resolveSnapshot!: (value: typeof snapshot) => void;
        plugin.getMemoryControlCenterSnapshot.mockImplementationOnce(() => new Promise((resolve) => { resolveSnapshot = resolve; }));
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const container = new MockContainerEl('div');
        tab.containerEl = container as never;
        tab.display();
        const management = settingsDetailPanel(container, 'memory-management')!;
        const managementSummary = container.querySelector('.pa-settings-detail-page__header')!.querySelector('h2')!;
        const back = container.findAll('.pa-settings-detail-page__back')[0];
        const pendingTarget = () => (tab as unknown as { pendingMemoryControlCenterTargetId: unknown }).pendingMemoryControlCenterTargetId;

        jest.useFakeTimers();
        try {
            // Match openMemorySettings: immediate navigation, then one next-task replay.
            tab.openGroup('memory-personalization', 'missing-claim-id');
            setTimeout(() => tab.openGroup('memory-personalization', 'missing-claim-id'), 0);
            expect(pendingTarget()).toBe('missing-claim-id');
            expect(managementSummary.focus).not.toHaveBeenCalled();
            if (snapshotBeforeReplay) {
                resolveSnapshot(snapshot);
                await settleSettingsCallbacks();
            }
            jest.runOnlyPendingTimers();
            if (!snapshotBeforeReplay) {
                expect(pendingTarget()).toBe('missing-claim-id');
                expect(managementSummary.focus).not.toHaveBeenCalled();
                resolveSnapshot(snapshot);
                await settleSettingsCallbacks();
            }

            expect(management.hidden).toBe(false);
            expect(managementSummary.focus).toHaveBeenLastCalledWith({ preventScroll: true });
            expect(managementSummary.scrollIntoView).toHaveBeenLastCalledWith({ behavior: 'smooth', block: 'center' });
            expect(managementSummary.scrollIntoView.mock.invocationCallOrder.at(-1))
                .toBeGreaterThan(back.focus.mock.invocationCallOrder.at(-1) ?? 0);
            expect(pendingTarget()).toBeNull();
            expect(plugin.getMemoryControlCenterSnapshot).toHaveBeenCalledTimes(1);
        } finally {
            jest.useRealTimers();
        }
    });

    it.each(['reopen', 'local refresh'])('waits for the current snapshot after %s before resolving an exact Memory target', async (refreshMode) => {
        const plugin = makePlugin();
        const snapshot = await plugin.getMemoryControlCenterSnapshot();
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const container = new MockContainerEl('div');
        tab.containerEl = container as never;
        tab.display();
        await settleSettingsCallbacks();
        const nextSnapshot = { ...snapshot, items: [{
            id: 'confirmed:new-claim', claimId: 'new-claim', label: 'Synthetic Memory target',
            origin: 'confirmed_memory', authority: 'explicit_user', scopeLabel: 'Test vault',
            effect: 'stored_not_in_use', lifecycle: 'active', provenance: [], supportedActions: [],
        }] };
        let resolveSnapshot!: (value: typeof snapshot) => void;
        plugin.getMemoryControlCenterSnapshot.mockImplementationOnce(() => new Promise((resolve) => { resolveSnapshot = resolve; }));
        if (refreshMode === 'reopen') {
            tab.hide();
            tab.display();
        } else {
            (tab as unknown as { refreshMemoryControlCenter: () => void }).refreshMemoryControlCenter();
        }
        const managementSummary = container.querySelector('.pa-settings-detail-page__header')!.querySelector('h2')!;
        const back = container.findAll('.pa-settings-detail-page__back')[0];
        tab.openGroup('memory-personalization', 'new-claim');
        expect(managementSummary.focus).not.toHaveBeenCalled();
        expect((tab as unknown as { pendingMemoryControlCenterTargetId: unknown }).pendingMemoryControlCenterTargetId).toBe('new-claim');

        resolveSnapshot(nextSnapshot as unknown as typeof snapshot);
        await settleSettingsCallbacks();
        // A replay after completion must still choose the exact record, not its parent.
        tab.openGroup('memory-personalization', 'new-claim');
        const target = container.findAll('.pa-memory-control-center__item')
            .find((item) => item.dataset.paMemoryTargetId === 'new-claim')!;
        expect(target.focus).toHaveBeenLastCalledWith({ preventScroll: true });
        expect(target.scrollIntoView).toHaveBeenLastCalledWith({ behavior: 'smooth', block: 'center' });
        expect(target.scrollIntoView.mock.invocationCallOrder.at(-1))
            .toBeGreaterThan(back.focus.mock.invocationCallOrder.at(-1) ?? 0);
        expect((tab as unknown as { pendingMemoryControlCenterTargetId: unknown }).pendingMemoryControlCenterTargetId).toBeNull();
    });

    it.each(['memory', 'pagelet'])('returns from Note access to %s and restores the original trigger', from => {
        const app = makeMockApp();
        const plugin = makePlugin();
        const tab = new SettingTab(app as never, plugin as never);
        const container = new MockContainerEl('div');
        tab.containerEl = container as never;
        tab.display();

        const parent = openSettingsPage(container, from);
        const scope = openSettingsPage(container, 'source-scope', from);
        const section = scope.querySelector(`[data-pa-scope-section="${from}"]`)!;
        expect(section.focus).toHaveBeenCalled();
        expect(section.scrollIntoView).toHaveBeenCalledWith(expect.objectContaining({ block: 'start' }));
        expect(parent.hidden).toBe(true);
        const draft = mountedExcludedFoldersInput(container);
        draft.onChange!('private/draft');

        settingsBack(container);
        expect(scope.hidden).toBe(true);
        expect(parent.hidden).toBe(false);
        expect(settingsNav(container, 'source-scope', from).focus).toHaveBeenCalled();
        settingsBack(container);
        expect(container.findAll('.pa-settings-layout')[0].hidden).toBe(false);
        expect(container.findAll('.pa-settings-detail-page')[0].hidden).toBe(true);
        expect(settingsNav(container, from).focus).toHaveBeenCalled();
        openSettingsPage(container, 'source-scope');
        expect(mountedExcludedFoldersInput(container).value).toBe('private/draft');
        expect(plugin.saveSettingsPermissions).not.toHaveBeenCalled();
        expect(plugin.cancelActiveMemoryPreparation).not.toHaveBeenCalled();
        expect(app.secretStorage.getSecret).not.toHaveBeenCalled();
        expect(plugin.memoryManager.prepareFromCommand).not.toHaveBeenCalled();
    });

    it('updates the Memory summary from local snapshots without preparing or losing an edit', () => {
        const plugin = makePlugin();
        let refresh!: () => void;
        const unsubscribe = jest.fn();
        Object.assign(plugin, {
            onMemoryStatusChanged: (listener: () => void) => {
                refresh = listener;
                return unsubscribe;
            },
        });
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const container = new MockContainerEl('div');
        tab.containerEl = container as never;
        tab.display();
        const summary = () => mockDomTextContent(settingsNav(container, 'memory'));
        expect(summary()).toContain(pluginT('plugin.settings.home.memory.unknown'));
        const memory = openSettingsPage(container, 'memory');
        const draft = mountedExcludedFoldersInput(container);
        draft.onChange!('draft');
        const snapshot = { enabled: true, dirtyCount: 0, verificationPending: 0 };
        plugin.memoryManager.getStatusSnapshot.mockReturnValue({ ...snapshot, status: 'ready', indexedDocumentCount: 27 });
        refresh();
        expect(summary()).toContain(pluginT('plugin.settings.home.memory.ready'));
        expect(summary()).toContain('27');
        plugin.memoryManager.getStatusSnapshot.mockReturnValue({ ...snapshot, status: 'error' });
        refresh();
        expect(summary()).toContain(pluginT('plugin.settings.home.memory.unavailable'));
        expect(summary()).not.toContain('27');
        expect(memory.hidden).toBe(false);
        expect(mountedExcludedFoldersInput(container).value).toBe('draft');
        expect(plugin.memoryManager.getMaintenancePlan).not.toHaveBeenCalled();
        expect(plugin.runManualMemoryAction).not.toHaveBeenCalled();
        expect(plugin.saveSettingsPermissions).not.toHaveBeenCalled();
        tab.hide();
        expect(unsubscribe).toHaveBeenCalledTimes(1);
    });

    it('keeps Debug directly on the homepage with its retention explanation', async () => {
        const plugin = makePlugin();
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const container = new MockContainerEl('div');
        tab.containerEl = container as never;
        tab.display();

        const debug = getMockSettingRecords().find(row => row.name === 'Debug')!;
        const advanced = container.querySelector('#pa-settings-group-advanced')!;
        expect(advanced.findAll('div')).toContain(debug.controlEl);
        expect(advanced.findAll('details')).toHaveLength(0);
        expect(debug.desc).toContain('30 days');
        await debug.toggles[0].onChange!(true);
        await settleSettingsCallbacks();
        expect(plugin.settings.debug).toBe(true);
        expect(plugin.saveSettings).toHaveBeenCalledTimes(1);
    });

    it('keeps the provider editor reachable on hosts without a connections controller', () => {
        const plugin = makePlugin({ aiProvider: 'qwen', aiProviderPreset: 'qwen', baseURL: PROVIDER_PRESETS.qwen.baseURL });
        Object.assign(plugin, { getAIConnectionsController: undefined });
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const container = new MockContainerEl('div');
        tab.containerEl = container as never;
        tab.display();
        const provider = getMockSettingRecords().find(row => row.name === pluginT('plugin.settings.ai.provider.name'))!;
        expect(provider.dropdowns[0].value).toBe('qwen');
        const ai = openSettingsPage(container, 'ai-connections');
        expect(ai.findAll('div')).toContain(provider.controlEl);
        expect(plugin.getConfiguredAPITokenSecret).not.toHaveBeenCalled();
        expect(plugin.saveSettings).not.toHaveBeenCalled();
    });

    it('shows first setup in the AI overview when no provider or connections have been saved', () => {
        const plugin = makePlugin({ aiProvider: '' });
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const container = new MockContainerEl('div');
        tab.containerEl = container as never;
        tab.display();

        const firstSetup = pluginT('plugin.settings.connections.summary.firstSetup');
        expect(settingsNav(container, 'ai-connections').querySelector('.pa-settings-nav__desc')?.textContent)
            .toBe(firstSetup);
    });

    it('opens the lazy AI detail from one saved-state entry and returns to the overview', () => {
        const connections: AIConnectionsSettings = {
            schemaVersion: 1,
            connections: [
                { ...createConnectionDefaults('openai'), id: 'work', name: 'OpenAI Work', secretRef: 'work-key', revision: 0 },
            ],
            defaultConnectionId: 'work',
            bindings: { chat: { mode: 'inherit' }, embedding: { mode: 'connection', connectionId: 'work' }, image: { mode: 'inherit' } },
            memorySelection: { revision: 'saved', cause: 'configuration-change' }, migrationVersion: 1,
        };
        const plugin = makePlugin({ aiConnections: connections });
        (plugin as unknown as { memoryManager: null }).memoryManager = null;
        (plugin.vss as unknown as {
            previewEmbeddingConnection: () => Promise<'existing' | 'unprepared' | 'unknown'>;
        }).previewEmbeddingConnection = async (): Promise<'unknown'> => 'unknown';
        (plugin as unknown as { getAIConnectionsController: () => unknown }).getAIConnectionsController = () => ({
            getAIConnections: () => connections,
            resolveAIConnection: (purpose: 'chat' | 'embedding' | 'image') => resolveAIConnection(connections, purpose),
            getAIConnectionTokenState: () => 'unknown',
        }) as never;
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const container = new MockContainerEl('div');
        tab.containerEl = container as never;

        tab.display();

        const aiEntry = settingsNav(container, 'ai-connections');
        expect(mockDomTextContent(aiEntry)).toContain('OpenAI Work');
        expect(container.findAll('.pa-ai-connections')).toHaveLength(0);
        aiEntry.onclick!();
        const detail = container.findAll('.pa-settings-detail-page')[0];
        const aiPanel = settingsDetailPanel(container, 'ai-connections');
        expect(detail?.hidden).toBe(false);
        expect(aiPanel).toBeDefined();
        expect(container.findAll('.pa-ai-connections')).toHaveLength(1);
        expect(getMockSettingRecords().some(record => record.name === 'AI Provider')).toBe(false);

        (container.findAll('.pa-settings-detail-page__back')[0] as unknown as { onclick?: () => void }).onclick?.();
        expect(container.findAll('.pa-settings-layout')[0]?.hidden).toBe(false);
        expect(detail?.hidden).toBe(true);
    });

    it('keeps a pending selection and replacement view aligned across hide and display', async () => {
        const connections: AIConnectionsSettings = {
            schemaVersion: 1,
            connections: [
                { ...createConnectionDefaults('openai'), id: 'work', name: 'OpenAI Work', secretRef: 'work-key', revision: 0 },
                { ...createConnectionDefaults('openai'), id: 'personal', name: 'OpenAI Personal', secretRef: 'personal-key', revision: 0 },
                { ...createConnectionDefaults('openai'), id: 'team', name: 'OpenAI Team', secretRef: 'team-key', revision: 0 },
            ],
            defaultConnectionId: 'work',
            bindings: { chat: { mode: 'inherit' }, embedding: { mode: 'inherit' }, image: { mode: 'inherit' } },
            memorySelection: { revision: 'saved', cause: 'configuration-change' }, migrationVersion: 1,
        };
        const plugin = makePlugin({ aiConnections: connections });
        (plugin as unknown as { memoryManager: null }).memoryManager = null;
        (plugin.vss as unknown as {
            previewEmbeddingConnection: () => Promise<'existing' | 'unprepared' | 'unknown'>;
        }).previewEmbeddingConnection = async (): Promise<'unknown'> => 'unknown';
        let settleSelection!: (result: AIConnectionSelectionResult) => void;
        const setAIConnectionSelection = jest.fn<PluginAIConfiguration['setAIConnectionSelection']>(
            () => new Promise(resolve => { settleSelection = resolve; }),
        );
        const configuration = {
            getAIConnections: () => connections,
            resolveAIConnection: (purpose: 'chat' | 'embedding' | 'image') => resolveAIConnection(connections, purpose),
            previewAIConnectionSelection: (patch: Parameters<typeof createSelectionPreview>[1]) =>
                createSelectionPreview(connections, patch),
            setAIConnectionSelection,
            getAIConnectionTokenState: () => 'unknown' as const,
        };
        (plugin as unknown as {
            getAIConnectionsController: () => typeof configuration;
        }).getAIConnectionsController = () => configuration;
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const container = new MockContainerEl('div');
        tab.containerEl = container as never;

        const openAI = () => openSettingsPage(container, 'ai-connections');
        let currentRenderStart = 0;
        tab.display();
        currentRenderStart = getMockSettingRecords().length;
        openAI();
        const firstView = (tab as unknown as { aiConnectionsView: unknown }).aiConnectionsView;
        const firstAIRoot = container.findAll('.pa-ai-connections')[0];
        const currentRecords = () => getMockSettingRecords().slice(currentRenderStart);
        const refreshCurrentView = (view: { refreshOverview(): void}) => {
            currentRenderStart = getMockSettingRecords().length;
            view.refreshOverview();
        };
        const defaultControl = () => currentRecords()
            .find(record => record.name === pluginT('plugin.settings.connections.default'))?.dropdowns[0];
        const currentApply = () => currentRecords()
            .flatMap(record => record.buttons)
            .find(button => button.text === pluginT('plugin.settings.connections.applySelection'));
        defaultControl()?.onChange?.('personal');
        const apply = currentApply();
        expect(apply).toBeDefined();
        const applying = apply?.onClick?.() as Promise<void>;

        tab.hide();
        firstAIRoot.remove();
        expect(firstAIRoot.isConnected).toBe(false);
        tab.display();
        currentRenderStart = getMockSettingRecords().length;
        openAI();
        const replacementView = (tab as unknown as { aiConnectionsView: unknown }).aiConnectionsView;
        expect(replacementView).not.toBe(firstView);
        expect(defaultControl()?.value).toBe('personal');
        expect(currentApply()).toBeDefined();

        settleSelection({ status: 'applied' });
        connections.defaultConnectionId = 'personal';
        await applying;
        await Promise.resolve();
        await Promise.resolve();

        refreshCurrentView(replacementView as { refreshOverview(): void });
        expect(defaultControl()?.value).toBe('personal');
        expect(connections.defaultConnectionId).toBe('personal');
        expect(setAIConnectionSelection).toHaveBeenCalledTimes(1);
        expect(currentApply()).toBeUndefined();

        connections.connections = connections.connections.filter(connection => connection.id !== 'personal');
        connections.defaultConnectionId = 'team';
        refreshCurrentView(replacementView as { refreshOverview(): void });
        expect(defaultControl()?.value).toBe('team');
        expect(currentApply()).toBeUndefined();
        const currentAIRoot = container.findAll('.pa-ai-connections').at(-1);
        expect(currentAIRoot?.findAll('p').some(paragraph => paragraph.attrs.role === 'alert')).toBe(false);

        connections.defaultConnectionId = 'work';
        refreshCurrentView(replacementView as { refreshOverview(): void });
        expect(defaultControl()?.value).toBe('work');
        expect(currentApply()).toBeUndefined();
        expect(mockDomTextContent(settingsNav(container, 'ai-connections'))).toContain('OpenAI Personal');
    });

    it('reactivates AI Memory checks and action feedback after returning and reopening', async () => {
        const connections: AIConnectionsSettings = {
            schemaVersion: 1,
            connections: [
                { ...createConnectionDefaults('openai'), id: 'work', name: 'OpenAI Work', secretRef: 'work-key', revision: 0 },
            ],
            defaultConnectionId: 'work',
            bindings: { chat: { mode: 'inherit' }, embedding: { mode: 'inherit' }, image: { mode: 'inherit' } },
            memorySelection: { revision: 'saved', cause: 'configuration-change' }, migrationVersion: 1,
        };
        const needsPrepare = {
            reason: 'settings-changed',
            action: 'rebuild',
            notesToCheck: 1,
            requiresApproval: true,
            canAnswerNow: true,
        } as const;
        const plugin = makePlugin({ aiConnections: connections });
        const plans = [
            new Promise<typeof needsPrepare>(() => undefined),
            new Promise<typeof needsPrepare>(resolve => { resolve(needsPrepare); }),
            Promise.resolve(needsPrepare),
        ];
        (plugin as unknown as { memoryManager: unknown }).memoryManager = {
            getStatusSnapshot: plugin.memoryManager.getStatusSnapshot,
            getMaintenancePlan: jest.fn(() => plans.shift()),
            getActivePreparationStatus: () => null,
        };
        (plugin as unknown as { getAIConnectionsController: () => unknown }).getAIConnectionsController = () => ({
            getAIConnections: () => connections,
            resolveAIConnection: (purpose: 'chat' | 'embedding' | 'image') => resolveAIConnection(connections, purpose),
            getAIConnectionTokenState: () => 'unknown',
        }) as never;
        let releaseMemoryAction!: () => void;
        plugin.runManualMemoryAction.mockImplementationOnce(() => new Promise<void>(resolve => {
            releaseMemoryAction = resolve;
        }));
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const container = new MockContainerEl('div');
        tab.containerEl = container as never;
        const openAI = () => openSettingsPage(container, 'ai-connections');
        const backToOverview = () => {
            (container.findAll('.pa-settings-detail-page__back')[0] as unknown as { onclick?: () => void }).onclick?.();
        };
        const memoryText = () => {
            const memory = container.findAll('.pa-ai-connections-memory')[0];
            return memory ? mockDomTextContent(memory) : '';
        };

        tab.display();
        openAI();
        expect(container.findAll('.pa-ai-connections-memory')).toHaveLength(1);
        expect(memoryText()).toContain(pluginT('plugin.settings.connections.checking'));
        backToOverview();
        openAI();

        expect((plugin.memoryManager as unknown as { getMaintenancePlan: jest.Mock }).getMaintenancePlan)
            .toHaveBeenCalledTimes(2);
        await Promise.resolve();
        await Promise.resolve();
        expect(memoryText()).toContain(pluginT('plugin.settings.connections.memoryNeedsPrepare'));
        const memory = container.findAll('.pa-ai-connections-memory')[0];
        const actions = memory.findAll('.pa-ai-connections-memory__actions')[0];
        expect(memory.children[0].tagName).toBe('p');
        expect(memory.children[0].findAll('button')).toHaveLength(0);
        expect(memory.children[1]).toBe(actions);
        expect(actions.children.map(child => child.textContent)).toEqual([
            pluginT('plugin.settings.connections.memory.prepare'),
            pluginT('plugin.settings.connections.memory.details'),
        ]);
        const prepareButton = () => container.findAll('button')
            .find(button => button.textContent === pluginT('plugin.settings.connections.memory.prepare'));
        prepareButton()?.dispatchEvent('click');
        expect(prepareButton()?.disabled).toBe(true);

        backToOverview();
        openAI();
        expect((plugin.memoryManager as unknown as { getMaintenancePlan: jest.Mock }).getMaintenancePlan)
            .toHaveBeenCalledTimes(3);
        await Promise.resolve();
        await Promise.resolve();
        expect(prepareButton()?.disabled).toBe(false);
        releaseMemoryAction();
        await Promise.resolve();
        expect(prepareButton()?.disabled).toBe(false);
    });

    it('consumes a before-display AI target once and lets it replace a group target', () => {
        const connections: AIConnectionsSettings = {
            schemaVersion: 1,
            connections: [
                { ...createConnectionDefaults('openai'), id: 'work', name: 'OpenAI Work', secretRef: 'work-key', revision: 0 },
            ],
            defaultConnectionId: 'work',
            bindings: { chat: { mode: 'inherit' }, embedding: { mode: 'inherit' }, image: { mode: 'inherit' } },
            memorySelection: { revision: 'saved', cause: 'configuration-change' }, migrationVersion: 1,
        };
        const plugin = makePlugin({ aiConnections: connections });
        (plugin as unknown as { memoryManager: null }).memoryManager = null;
        (plugin as unknown as { getAIConnectionsController: () => unknown }).getAIConnectionsController = () => ({
            getAIConnections: () => connections,
            resolveAIConnection: (purpose: 'chat' | 'embedding' | 'image') => resolveAIConnection(connections, purpose),
            getAIConnectionTokenState: () => 'unknown',
        }) as never;
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const container = new MockContainerEl('div');
        tab.containerEl = container as never;
        const focusTarget = jest.spyOn(AIConnectionsSettingsView.prototype, 'focusSelectionTarget');

        try {
            tab.openGroup('system');
            tab.openAIDetail('embedding');
            tab.display();

            expect(container.findAll('.pa-settings-detail-page')[0]?.hidden).toBe(false);
            expect(settingsDetailPanel(container, 'ai-connections')?.hidden).toBe(false);
            expect(container.querySelector('#pa-settings-group-advanced')?.focus).not.toHaveBeenCalled();
            expect(focusTarget).toHaveBeenLastCalledWith('embedding');

            (container.findAll('.pa-settings-detail-page__back')[0] as unknown as { onclick?: () => void }).onclick?.();
            focusTarget.mockClear();
            tab.display();
            expect(container.findAll('.pa-settings-layout')[0]?.hidden).toBe(false);
            expect(container.findAll('.pa-settings-detail-page')[0]?.hidden).toBe(true);
            expect(focusTarget).not.toHaveBeenCalled();
        } finally {
            focusTarget.mockRestore();
        }
    });

    it('replaces an older pending group target with the latest explicit group request', () => {
        const tab = new SettingTab(makeMockApp() as never, makePlugin() as never);
        const container = new MockContainerEl('div');
        tab.containerEl = container as never;

        tab.openGroup('features');
        tab.openGroup('system');
        tab.display();

        expect(settingsDetailPanel(container, 'pagelet')?.hidden).toBe(true);
        expect(container.querySelector('#pa-settings-group-advanced')?.focus).toHaveBeenCalled();
        expect(container.findAll('.pa-settings-detail-page')[0].hidden).toBe(true);
        tab.openGroup('ai-provider');
        expect(settingsNav(container, 'ai-connections').focus).toHaveBeenCalled();
        expect(container.findAll('.pa-settings-detail-page')[0].hidden).toBe(true);
    });

    it('returns from Memory to AI and clears that source on an external deep link', () => {
        const connections: AIConnectionsSettings = {
            schemaVersion: 1,
            connections: [
                { ...createConnectionDefaults('openai'), id: 'work', name: 'OpenAI Work', secretRef: 'work-key', revision: 0 },
            ],
            defaultConnectionId: 'work',
            bindings: { chat: { mode: 'inherit' }, embedding: { mode: 'inherit' }, image: { mode: 'inherit' } },
            memorySelection: { revision: 'saved', cause: 'configuration-change' }, migrationVersion: 1,
        };
        const plugin = makePlugin({ aiConnections: connections });
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const container = new MockContainerEl('div');
        tab.containerEl = container as never;
        tab.display();
        const ai = openSettingsPage(container, 'ai-connections');
        const openMemory = () => ai.findAll('button')
            .find(button => button.textContent === pluginT('plugin.settings.connections.memory.details'))!
            .dispatchEvent('click');
        openMemory();
        const memory = settingsDetailPanel(container, 'memory')!;
        expect(memory.hidden).toBe(false);
        expect(ai.hidden).toBe(true);
        settingsBack(container);
        expect(ai.hidden).toBe(false);
        expect(memory.hidden).toBe(true);

        openMemory();
        tab.openGroup('memory-personalization', undefined, { external: true });
        expect(settingsDetailPanel(container, 'memory-management')?.hidden).toBe(false);
        settingsBack(container);
        expect(container.findAll('.pa-settings-layout')[0].hidden).toBe(false);

        openSettingsPage(container, 'memory');
        openSettingsPage(container, 'ai-connections', 'memory');
        openMemory();
        expect(memory.hidden).toBe(false);
        settingsBack(container);
        expect(container.findAll('.pa-settings-layout')[0].hidden).toBe(false);
    });

    it('uses the shared AI back level for Escape from an open connection editor', () => {
        const connections: AIConnectionsSettings = {
            schemaVersion: 1,
            connections: [
                { ...createConnectionDefaults('openai'), id: 'work', name: 'OpenAI Work', secretRef: 'work-key', revision: 0 },
            ],
            defaultConnectionId: 'work',
            bindings: { chat: { mode: 'inherit' }, embedding: { mode: 'inherit' }, image: { mode: 'inherit' } },
            memorySelection: { revision: 'saved', cause: 'configuration-change' }, migrationVersion: 1,
        };
        const plugin = makePlugin({ aiConnections: connections });
        (plugin as unknown as { memoryManager: null }).memoryManager = null;
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const container = new MockContainerEl('div');
        tab.containerEl = container as never;
        tab.display();
        tab.openAIDetail('default');
        const aiView = (tab as unknown as {
            aiConnectionsView: { editor(connection: AIConnection): void };
        }).aiConnectionsView;
        Object.assign(container.findAll('.pa-ai-connections')[0], { ownerDocument: document });
        aiView.editor(connections.connections[0]);
        expect(container.findAll('.pa-settings-detail-page')[0]?.hidden).toBe(false);

        container.dispatchEvent({
            type: 'keydown',
            key: 'Escape',
            target: container,
            preventDefault: () => undefined,
        });

        expect(container.findAll('.pa-settings-detail-page')[0]?.hidden).toBe(false);
        expect(container.querySelectorAll('h3').map(node => node.textContent))
            .not.toContain(pluginT('plugin.settings.connections.editTitle', 'en', { name: 'OpenAI Work' }));
    });

    it('respects reduced motion and keeps navigation usable when matchMedia throws', () => {
        const plugin = makePlugin();
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const scrollBehavior = () => (
            tab as unknown as { settingsScrollBehavior: () => ScrollBehavior }
        ).settingsScrollBehavior();
        const documentMock = globalThis.document as unknown as {
            defaultView?: { matchMedia: (query: string) => { matches: boolean } };
        };

        documentMock.defaultView = {
            matchMedia: jest.fn(() => ({ matches: true })),
        };
        expect(scrollBehavior()).toBe('auto');

        documentMock.defaultView = {
            matchMedia: jest.fn(() => { throw new Error('unsupported'); }),
        };
        expect(scrollBehavior()).toBe('smooth');
    });

    it('renders the canonical overview by default without Debug or preview-only copy', async () => {
        const plugin = makePlugin({ debug: false });
        plugin.getMemoryControlCenterSnapshot.mockResolvedValue({
            generatedAt: '2026-07-10T08:00:00.000Z',
            noteMemory: { enabled: true, status: 'ready', indexedDocumentCount: 2 },
            vaultInsights: {
                enabled: true,
                status: 'ready',
                generatedAt: '2026-07-10T08:00:00.000Z',
                fileCount: 2,
            },
            profile: {
                enabled: true,
                status: 'ready',
                updatedAt: '2026-07-10T08:00:00.000Z',
                itemCount: 1,
            },
            durable: { activeCount: 2, pausedCount: 1, staleCount: 1 },
            boundary: {
                vaultScoped: true,
                deviceLocalProven: false,
                explanationKey: 'plugin.settings.memoryControlCenter.boundary.compatibility',
            },
            governanceMode: 'effect_based',
            items: [
                {
                    id: 'vault-insights',
                    label: 'Internal aggregate label',
                    origin: 'vault_insights',
                    authority: 'pa_inference',
                    scopeLabel: 'Test vault',
                    effect: 'future_answers',
                    lifecycle: 'derived',
                    provenance: [{
                        kind: 'vault_aggregate',
                        generatedAt: '2026-07-10T08:00:00.000Z',
                        dataBoundaryFingerprint: 'boundary:test',
                        includedFileCount: 2,
                        coverage: 'representative',
                        representativeSourceRefs: [{ path: 'notes/example.md' }],
                    }],
                    observedAt: '2026-07-10T08:00:00.000Z',
                    supportedActions: [],
                },
                {
                    id: 'profile:one',
                    label: 'Prefer concise Chinese replies.',
                    origin: 'user_profile',
                    authority: 'explicit_user',
                    scopeLabel: 'Test vault',
                    effect: 'future_answers',
                    lifecycle: 'derived',
                    provenance: [{
                        kind: 'conversation',
                        conversationId: 'conversation-private-id',
                        observedAt: '2026-07-10T08:00:00.000Z',
                    }],
                    observedAt: '2026-07-10T08:00:00.000Z',
                    supportedActions: [],
                },
                {
                    id: 'saved:auto',
                    claimId: 'saved:auto',
                    label: 'PA inferred a concise planning preference.',
                    origin: 'confirmed_memory',
                    authority: 'pa_inference',
                    scopeLabel: 'Test vault',
                    effect: 'future_answers',
                    lifecycle: 'active',
                    provenance: [{ kind: 'note', sourceRef: { path: 'notes/auto.md' } }],
                    updatedAt: '2026-07-10T08:00:00.000Z',
                    supportedActions: [],
                },
                {
                    id: 'confirmed:forgotten',
                    label: 'secret forgotten content',
                    origin: 'confirmed_memory',
                    authority: 'explicit_user',
                    scopeLabel: 'private/secret.md',
                    effect: 'none',
                    lifecycle: 'forgotten_marker',
                    provenance: [{ kind: 'note', sourceRef: { path: 'private/secret.md' } }],
                    updatedAt: '2026-07-10T08:00:00.000Z',
                    supportedActions: [],
                },
            ],
            degradedSources: [{ source: 'confirmed_memory', code: 'malformed_confirmed_record' }],
        } as never);
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const containerEl = new MockContainerEl('div');
        tab.containerEl = containerEl as never;

        tab.display();
        await Promise.resolve();
        await Promise.resolve();

        const overview = containerEl.findAll('.pa-memory-control-center')[0];
        const collectText = (node: MockDomNode): string => [
            node.textContent,
            ...node.children.map(collectText),
        ].join(' ');
        const renderedText = collectText(overview);
        expect(renderedText).toContain('Prefer concise Chinese replies.');
        expect(renderedText).toContain('Learned from your interactions');
        expect(renderedText).toContain('Explicitly stated by you');
        expect(renderedText).toContain('Test vault');
        expect(renderedText).toContain('May shape future answers');
        expect(renderedText).toContain('Representative examples, not a complete source list');
        expect(renderedText).toContain('Representative note: notes/example.md');
        expect(renderedText).toContain('2 notes within the allowed boundary');
        expect(renderedText).toContain('Some saved understanding could not be read');
        expect(renderedText).toContain('2 in use');
        expect(renderedText).toContain('Paused: 1 · Needs refresh: 1');
        expect(renderedText).toContain('Forgotten marker');
        expect(renderedText).toContain('does not yet claim that every item is device-only');
        expect(renderedText).not.toContain('Development preview');
        expect(overview.findAll('.pa-memory-control-center__preview')).toHaveLength(0);
        expect(renderedText).not.toContain('conversation-private-id');
        expect(renderedText).not.toContain('secret forgotten content');
        const autoSavedItem = overview.findAll('.pa-memory-control-center__item')
            .find((item) => item.dataset.paMemoryTargetId === 'saved:auto');
        const autoSavedText = autoSavedItem ? collectText(autoSavedItem) : '';
        expect(autoSavedText).toContain('Saved understanding');
        expect(autoSavedText).not.toContain('Saved after confirmation');
        expect(renderedText).not.toContain('private/secret.md');
        expect(renderedText).not.toMatch(/\b(VSS|RAG|OPFS|SQLite|Type A|Type C|embedding|vector)\b/i);
        expect(overview.findAll('button')).toHaveLength(0);
        expect(plugin.saveSettings).not.toHaveBeenCalled();
    });

    it('keeps snapshot load failures contained and offers an accessible retry', async () => {
        const plugin = makePlugin({ debug: false });
        plugin.getMemoryControlCenterSnapshot.mockRejectedValueOnce(new Error('snapshot unavailable'));
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const containerEl = new MockContainerEl('div');
        tab.containerEl = containerEl as never;

        tab.display();
        await Promise.resolve();
        await Promise.resolve();

        const body = containerEl.findAll('.pa-memory-control-center__body')[0];
        const liveStatus = containerEl.findAll('.pa-memory-control-center__live-status')[0];
        expect(body.attrs['aria-busy']).toBe('false');
        expect(body.attrs['aria-live']).toBeUndefined();
        expect(liveStatus.classes).toContain('pa-sr-only');
        expect(liveStatus.attrs).toMatchObject({
            role: 'status',
            'aria-live': 'polite',
            'aria-atomic': 'true',
            tabindex: '-1',
        });
        expect(body.findAll('.pa-memory-control-center__error')[0]?.textContent)
            .toContain('Memory and personalization could not be loaded');

        const retry = body.findAll('button').find((button) => button.textContent === 'Retry');
        expect(retry).toBeDefined();
        expect(liveStatus.focus).not.toHaveBeenCalled();
        retry?.dispatchEvent('click');
        expect(liveStatus.focus).toHaveBeenCalledWith({ preventScroll: true });
        for (let index = 0; index < 4; index += 1) await Promise.resolve();

        expect(plugin.getMemoryControlCenterSnapshot).toHaveBeenCalledTimes(2);
        expect(body.attrs['aria-busy']).toBe('false');
        expect(body.findAll('.pa-memory-control-center__card')).toHaveLength(4);
        expect(liveStatus.textContent).toContain('Memory and personalization loaded');
    });

    it('keeps a failed correction editable and validates Save as the user types', async () => {
        const plugin = makePlugin({ debug: false });
        plugin.runMemoryControlCenterAction.mockResolvedValue({
            ok: false,
            message: 'Correction was not saved.',
        });
        const displayedItem = {
            id: 'claim-correction',
            claimId: 'claim-correction',
            revisionId: 'revision-displayed',
            label: 'Keep answers concise.',
            origin: 'user_profile',
            authority: 'explicit_user',
            scopeLabel: 'Test vault',
            effect: 'future_answers',
            lifecycle: 'active',
            provenance: [{ kind: 'conversation', conversationId: 'conversation-correction' }],
            supportedActions: ['correct'],
        };
        const displayedSnapshot = {
            generatedAt: '2026-07-10T08:00:00.000Z',
            noteMemory: { enabled: false, status: 'disabled' },
            vaultInsights: { enabled: false, status: 'disabled' },
            profile: { enabled: true, status: 'ready', itemCount: 1 },
            durable: { activeCount: 1, pausedCount: 0, staleCount: 0 },
            boundary: {
                vaultScoped: true,
                deviceLocalProven: true,
                explanationKey: 'plugin.settings.memoryControlCenter.boundary.deviceLocal',
            },
            governanceMode: 'effect_based',
            items: [displayedItem],
            recentChanges: [],
            degradedSources: [],
        };
        plugin.getMemoryControlCenterSnapshot.mockResolvedValue(displayedSnapshot as never);
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const containerEl = new MockContainerEl('div');
        tab.containerEl = containerEl as never;
        tab.display();
        await Promise.resolve();
        await Promise.resolve();
        const displaySpy = jest.spyOn(tab, 'display');
        displaySpy.mockClear();

        containerEl.findAll('button')
            .find((button) => button.textContent === 'Correct')
            ?.dispatchEvent('click');
        const editor = containerEl.findAll('.pa-memory-control-center__correction')[0];
        const input = editor.findAll('textarea')[0];
        const save = editor.findAll('button')
            .find((button) => button.textContent === 'Save correction');
        expect(save?.disabled).toBe(true);

        plugin.getMemoryControlCenterSnapshot.mockResolvedValue({
            ...displayedSnapshot,
            items: [{
                ...displayedItem,
                revisionId: 'revision-current-after-editing',
            }],
        } as never);

        input.value = 'Keep answers concise.';
        input.dispatchEvent('input');
        expect(save?.disabled).toBe(true);
        input.value = '   ';
        input.dispatchEvent('input');
        expect(save?.disabled).toBe(true);
        input.value = 'Keep answers concise and source-backed.';
        input.dispatchEvent('input');
        expect(save?.disabled).toBe(false);

        save?.dispatchEvent('click');
        for (let index = 0; index < 4; index += 1) await Promise.resolve();

        expect(plugin.runMemoryControlCenterAction).toHaveBeenCalledWith(
            'correct',
            'claim-correction',
            'Keep answers concise and source-backed.',
            { expectedRevisionId: 'revision-displayed' },
        );
        expect(displaySpy).not.toHaveBeenCalled();
        expect(containerEl.findAll('.pa-memory-control-center__correction')).toContain(editor);
        expect(input.value).toBe('Keep answers concise and source-backed.');
        expect(save?.disabled).toBe(false);
        expect(input.focus).toHaveBeenLastCalledWith({ preventScroll: true });
    });

    it('round-trips a legacy Pagelet record ID to the exact Settings item', async () => {
        const legacyRecordId = 'legacy-record-exact';
        const snapshot = buildMemoryControlCenterSnapshot({
            now: new Date('2026-07-10T08:00:00.000Z'),
            noteMemory: { enabled: false, status: 'disabled' },
            vaultInsights: {
                enabled: false,
                storageState: 'not_loaded',
                currentDataBoundaryFingerprint: 'boundary:test',
                snapshot: null,
            },
            profile: { featureEnabled: false, storageState: 'empty', snapshot: null },
            confirmedRecords: [{
                id: legacyRecordId,
                type: 'preference',
                lifecycle: 'active',
                sensitivity: 'low',
                sourceRefs: [{ path: 'notes/preference.md', evidenceStrength: 'strong' }],
                summary: 'Prefer concise replies.',
                scope: { kind: 'current_note', paths: ['notes/preference.md'] },
                createdAt: '2026-07-01T08:00:00.000Z',
                updatedAt: '2026-07-09T08:00:00.000Z',
                confirmationStrength: 'explicit',
            }],
            boundary: {
                vaultScopeLabel: 'Test vault',
                deviceLocalProven: false,
                explanationKey: 'plugin.settings.memoryControlCenter.boundary.compatibility',
            },
            capabilities: {
                correct: false,
                undoRecentChange: false,
                pauseUse: false,
                resumeUse: false,
                forget: false,
            },
        });
        const plugin = makePlugin({ debug: false });
        plugin.getMemoryControlCenterSnapshot.mockResolvedValue({
            ...snapshot,
            governanceMode: 'legacy_threshold',
        } as never);
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const containerEl = new MockContainerEl('div');
        tab.containerEl = containerEl as never;

        tab.openGroup('memory-personalization', legacyRecordId);
        tab.display();
        await Promise.resolve();
        await Promise.resolve();

        const target = containerEl.findAll('.pa-memory-control-center__item')
            .find((item) => item.dataset.paMemoryTargetId === legacyRecordId);
        expect(target).toBeDefined();
        expect(target?.focus).toHaveBeenCalledWith({ preventScroll: true });
        expect(target?.classes).toContain('pa-memory-control-center__item--targeted');
    });

    it('edits complete typed style text and scene through the dedicated coordinator adapter', async () => {
        const plugin = makePlugin();
        const correctWritingStyleMemory = jest.fn(async (_claimId: string, _text: string, _scene: unknown) => ({ ok: false, message: 'Keep editing' }));
        Object.assign(plugin, { correctWritingStyleMemory });
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const article = new MockDomNode('article'), actions = new MockDomNode('div');
        const scene = { writingTask: 'copywriting', purpose: 'social_share', audience: 'friends', domain: 'travel' };
        const item = { id: 'style-1', claimId: 'style-1', label: 'Style summary', writingStyle: { exactText: '原来的完整样例', scene, writingVersionId: 'v1' } };
        (tab as any).renderMemoryControlCenterCorrectionEditor(article, actions, item);
        const textarea = article.findAll('textarea')[0], fields = article.findAll('input');
        const save = article.findAll('button').find((button) => button.textContent === 'Save correction')!;
        expect(textarea.textContent).toBe('原来的完整样例');
        textarea.value = '  更正的完整文字\n'; textarea.dispatchEvent('input');
        fields[3].value = '美食'; fields[3].dispatchEvent('input');
        expect(save.disabled).toBe(false); save.dispatchEvent('click');
        for (let i = 0; i < 5; i++) await Promise.resolve();
        expect(correctWritingStyleMemory).toHaveBeenCalledWith('style-1', '  更正的完整文字\n', { ...scene, domain: 'food' });
        expect(plugin.runMemoryControlCenterAction).not.toHaveBeenCalled();
        textarea.value = '🙂'.repeat(2049); textarea.dispatchEvent('input'); expect(save.disabled).toBe(true);
    });

    it('uses outcome language when saved understanding is unavailable', async () => {
        const plugin = makePlugin({ debug: false });
        plugin.getMemoryControlCenterSnapshot.mockResolvedValue({
            generatedAt: '2026-07-10T08:00:00.000Z',
            noteMemory: { enabled: false, status: 'disabled' },
            vaultInsights: { enabled: false, status: 'disabled' },
            profile: { enabled: false, status: 'disabled', itemCount: 0 },
            durable: { activeCount: 0, pausedCount: 0, staleCount: 0 },
            boundary: {
                vaultScoped: true,
                deviceLocalProven: false,
                explanationKey: 'plugin.settings.memoryControlCenter.boundary.compatibility',
            },
            governanceMode: 'unavailable',
            items: [],
            recentChanges: [],
            degradedSources: [],
        } as never);
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const containerEl = new MockContainerEl('div');
        tab.containerEl = containerEl as never;

        tab.display();
        await Promise.resolve();
        await Promise.resolve();

        const warning = containerEl.findAll('.pa-memory-control-center__warning')
            .find((item) => item.textContent.includes('Saved understanding is temporarily unavailable'));
        expect(warning?.textContent).toContain('will not apply new changes');
        expect(warning?.textContent).not.toMatch(/governance|automatic-accept/i);
    });

    it('routes governed item and Recent changes actions with their exact claim and event IDs', async () => {
        const plugin = makePlugin({ debug: false });
        plugin.runMemoryControlCenterAction.mockResolvedValue({ ok: true, message: 'Memory updated.' });
        plugin.getMemoryControlCenterSnapshot.mockResolvedValue({
            generatedAt: '2026-07-10T08:00:00.000Z',
            noteMemory: { enabled: true, status: 'ready', indexedDocumentCount: 1 },
            vaultInsights: { enabled: false, status: 'disabled' },
            profile: { enabled: true, status: 'ready', itemCount: 1 },
            durable: { activeCount: 1, pausedCount: 0, staleCount: 0 },
            boundary: {
                vaultScoped: true,
                deviceLocalProven: true,
                explanationKey: 'plugin.settings.memoryControlCenter.boundary.deviceLocal',
            },
            governanceMode: 'effect_based',
            items: [{
                id: 'item-display-id',
                claimId: 'claim-exact-123',
                label: 'Use concise source-backed answers.',
                origin: 'user_profile',
                authority: 'user_correction',
                scopeLabel: 'Test vault',
                effect: 'future_answers',
                lifecycle: 'active',
                provenance: [{
                    kind: 'conversation',
                    conversationId: 'conversation-private-id',
                    observedAt: '2026-07-10T07:00:00.000Z',
                }],
                updatedAt: '2026-07-10T08:00:00.000Z',
                supportedActions: ['pause_use', 'apply_device_wide'],
            }, {
                id: 'claim-forget-pending',
                claimId: 'claim-forget-pending',
                label: '',
                origin: 'confirmed_memory',
                authority: 'source_observation',
                scopeLabel: '',
                effect: 'none',
                lifecycle: 'forget_pending',
                provenance: [],
                updatedAt: '2026-07-10T08:05:00.000Z',
                supportedActions: ['retry_forget'],
            }],
            recentChanges: [{
                id: 'event-exact-456',
                claimId: 'claim-exact-123',
                kind: 'correct',
                occurredAt: '2026-07-10T08:00:00.000Z',
                label: 'Use concise source-backed answers.',
                sourcePath: 'notes/preference.md',
                scopeLabel: 'Test vault',
                effect: 'future_answers',
                status: 'active',
                redacted: false,
                supportedActions: ['undo_recent_change'],
            }],
            degradedSources: [],
        } as never);
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const containerEl = new MockContainerEl('div');
        tab.containerEl = containerEl as never;

        tab.openGroup('memory-personalization', 'claim-exact-123');
        tab.display();
        await Promise.resolve();
        await Promise.resolve();

        const exactTarget = containerEl.findAll('.pa-memory-control-center__item')
            .find((item) => item.dataset.paMemoryTargetId === 'claim-exact-123');
        expect(exactTarget).toBeDefined();
        expect(exactTarget?.scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' });
        expect(exactTarget?.focus).toHaveBeenCalledWith({ preventScroll: true });
        expect(exactTarget?.classes).toContain('pa-memory-control-center__item--targeted');
        for (let ancestor = exactTarget?.parentElement; ancestor; ancestor = ancestor.parentElement) {
            if (ancestor.tagName === 'details') expect(ancestor.open).toBe(true);
        }
        const displayAfterOpen = jest.spyOn(tab, 'display');
        const scopeDraft = mountedExcludedFoldersInput(containerEl);
        scopeDraft.onChange!('private/uncommitted');

        const pause = containerEl.findAll('button')
            .find((button) => button.textContent === 'Pause use');
        const applyDeviceWide = containerEl.findAll('button')
            .find((button) => button.textContent === 'Use across vaults on this device');
        const undo = containerEl.findAll('button')
            .find((button) => button.textContent === 'Undo this change');
        const retryForget = containerEl.findAll('button')
            .find((button) => button.textContent === 'Retry cleanup');
        expect(pause).toBeDefined();
        expect(applyDeviceWide).toBeDefined();
        expect(undo).toBeDefined();
        expect(retryForget).toBeDefined();
        const collectTargetText = (node: MockDomNode): string => [
            node.textContent,
            ...node.children.map(collectTargetText),
        ].join(' ');
        const recentChange = containerEl.findAll('.pa-memory-control-center__item')
            .find((item) => item.dataset.paMemoryTargetId === 'event-exact-456');
        expect(recentChange).toBeDefined();
        expect(collectTargetText(recentChange!)).toContain('Understanding corrected');
        expect(collectTargetText(recentChange!)).toContain('Use concise source-backed answers.');
        expect(collectTargetText(containerEl)).toContain('Source note: notes/preference.md');
        expect(collectTargetText(containerEl)).toContain('The saved content and source details are already unavailable');
        pause?.dispatchEvent('click');
        for (let index = 0; index < 6; index += 1) await Promise.resolve();

        expect(plugin.runMemoryControlCenterAction).toHaveBeenCalledWith(
            'pause_use',
            'claim-exact-123',
            undefined,
        );
        expect(displayAfterOpen).not.toHaveBeenCalled();
        expect(plugin.getMemoryControlCenterSnapshot).toHaveBeenCalledTimes(2);
        const currentDraft = mountedExcludedFoldersInput(containerEl);
        expect(currentDraft).toBe(scopeDraft);
        expect(currentDraft.value).toBe('private/uncommitted');
        expect(plugin.settings.dataBoundary.excludedFolders).not.toContain('private/uncommitted');
        expect(settingsDetailPanel(containerEl, 'memory-maintenance')
            ?.findAll('.pa-memory-control-center__recovery')).toHaveLength(1);

        applyDeviceWide?.dispatchEvent('click');
        for (let index = 0; index < 6; index += 1) await Promise.resolve();

        expect(plugin.runMemoryControlCenterAction).toHaveBeenCalledWith(
            'apply_device_wide',
            'claim-exact-123',
            undefined,
        );

        undo?.dispatchEvent('click');
        for (let index = 0; index < 6; index += 1) await Promise.resolve();

        expect(plugin.runMemoryControlCenterAction).toHaveBeenCalledWith(
            'undo_recent_change',
            'event-exact-456',
            undefined,
        );
        retryForget?.dispatchEvent('click');
        for (let index = 0; index < 6; index += 1) await Promise.resolve();
        expect(plugin.runMemoryControlCenterAction).toHaveBeenCalledWith(
            'retry_forget',
            'claim-forget-pending',
            undefined,
        );
        expect(plugin.runMemoryControlCenterAction).not.toHaveBeenCalledWith(
            expect.anything(),
            'item-display-id',
            expect.anything(),
        );
    });

    it('offers one explicit upgrade action only for legacy mode, preserves failure feedback, and ignores stale completion', async () => {
        const plugin = makePlugin({ debug: false });
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const container = new MockContainerEl('div'); tab.containerEl = container as never;
        const base = await plugin.getMemoryControlCenterSnapshot();
        plugin.getMemoryControlCenterSnapshot.mockResolvedValue({ ...base, governanceMode: 'legacy_threshold' } as never);
        tab.display(); for (let i = 0; i < 5; i++) await Promise.resolve();
        const action = container.findAll('button').find((node) => node.textContent === 'Check and upgrade')!;
        expect(action).toBeDefined();
        let finish!: (value: { ok: boolean; message: string }) => void;
        plugin.checkAndUpgradeMemoryGovernance.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
        const modalCount = (globalThis as typeof globalThis & { __paModalInstances?: unknown[] }).__paModalInstances?.length ?? 0;
        action.dispatchEvent('click'); action.dispatchEvent('click');
        expect(plugin.checkAndUpgradeMemoryGovernance).toHaveBeenCalledTimes(1);
        expect((globalThis as typeof globalThis & { __paModalInstances?: unknown[] }).__paModalInstances?.length ?? 0).toBe(modalCount);
        finish({ ok: false, message: 'Original sources are missing; nothing changed.' });
        for (let i = 0; i < 5; i++) await Promise.resolve();
        expect(action.disabled).toBe(false);
        expect(container.findAll('p').some((node) => node.attrs.role === 'status' && node.textContent.includes('Original sources are missing'))).toBe(true);
        action.dispatchEvent('click');
        plugin.getMemoryControlCenterSnapshot.mockResolvedValue({ ...base, governanceMode: 'effect_based' } as never);
        tab.display(); for (let i = 0; i < 5; i++) await Promise.resolve();
        finish({ ok: true, message: 'Upgrade complete.' });
        for (let i = 0; i < 5; i++) await Promise.resolve();
        expect(container.findAll('button').some((node) => node.textContent === 'Check and upgrade')).toBe(false);
    });

    it('refreshes live legacy Memory controls after a successful upgrade without rebuilding Settings', async () => {
        const plugin = makePlugin({ memoryEnabled: true, confirmedMemoryCount: 30 });
        plugin.getMemoryGovernanceUiMode.mockReturnValue('legacy_threshold');
        const base = await plugin.getMemoryControlCenterSnapshot();
        plugin.getMemoryControlCenterSnapshot.mockResolvedValue({ ...base, governanceMode: 'legacy_threshold' } as never);
        plugin.checkAndUpgradeMemoryGovernance.mockImplementation(async () => {
            plugin.getMemoryGovernanceUiMode.mockReturnValue('effect_based');
            plugin.getMemoryControlCenterSnapshot.mockResolvedValue({ ...base, governanceMode: 'effect_based' } as never);
            return { ok: true, message: 'Upgrade complete.' };
        });
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const container = new MockContainerEl('div');
        tab.containerEl = container as never;
        tab.display();
        await settleSettingsCallbacks();
        const autoSetting = getMockSettingRecords().find((row) => row.name === 'Remember trusted suggestions automatically')!;
        expect(autoSetting.controlEl?.isConnected).toBe(true);
        const display = jest.spyOn(tab, 'display');
        container.findAll('button').find((button) => button.textContent === 'Check and upgrade')!.dispatchEvent('click');
        await settleSettingsCallbacks();
        expect(plugin.checkAndUpgradeMemoryGovernance).toHaveBeenCalledTimes(1);
        expect(autoSetting.controlEl?.isConnected).toBe(false);
        expect(display).not.toHaveBeenCalled();
    });

    it('shows fresh recovery proof and a safe reason when finalization is blocked', async () => {
        const baseSnapshot = {
            generatedAt: '2026-07-10T08:00:00.000Z',
            noteMemory: { enabled: false, status: 'disabled' },
            vaultInsights: { enabled: false, status: 'disabled' },
            profile: { enabled: false, status: 'disabled', itemCount: 0 },
            durable: { activeCount: 0, pausedCount: 0, staleCount: 0 },
            boundary: {
                vaultScoped: true,
                deviceLocalProven: false,
                explanationKey: 'plugin.settings.memoryControlCenter.boundary.compatibility',
            },
            governanceMode: 'effect_based',
            items: [],
            recentChanges: [],
            degradedSources: [],
        } as const;
        const collectText = (node: MockDomNode): string => [
            node.textContent,
            ...node.children.map(collectText),
        ].join(' ');

        const freshPlugin = makePlugin({ debug: false });
        freshPlugin.getMemoryControlCenterSnapshot.mockResolvedValue({
            ...baseSnapshot,
            compatibilityFinalization: {
                phase: 'compatibility',
                eligible: true,
                confirmationToken: 'fresh-token',
                legacyRecordCount: 1,
                legacyMemoryQueueCount: 0,
                warningCode: 'other_devices_may_still_depend_on_legacy_data',
                requiresFreshRestoreProof: true,
            },
        } as never);
        const freshTab = new SettingTab(makeMockApp() as never, freshPlugin as never);
        const freshContainer = new MockContainerEl('div');
        freshTab.containerEl = freshContainer as never;
        freshTab.display();
        await Promise.resolve();
        await Promise.resolve();

        expect(collectText(freshContainer)).toContain(
            'The previous recovery window ended. Before cleanup, PA will create a temporary local recovery copy',
        );

        const blockedPlugin = makePlugin({ debug: false });
        blockedPlugin.getMemoryControlCenterSnapshot.mockResolvedValue({
            ...baseSnapshot,
            compatibilityFinalization: {
                phase: 'compatibility',
                eligible: false,
                legacyRecordCount: 0,
                legacyMemoryQueueCount: 0,
                warningCode: 'other_devices_may_still_depend_on_legacy_data',
                blockedReason: 'finalization_pending_operations',
            },
        } as never);
        const blockedTab = new SettingTab(makeMockApp() as never, blockedPlugin as never);
        const blockedContainer = new MockContainerEl('div');
        blockedTab.containerEl = blockedContainer as never;
        blockedTab.display();
        await Promise.resolve();
        await Promise.resolve();

        const blockedText = collectText(blockedContainer);
        expect(blockedText).toContain('PA is still finishing another Memory change.');
        expect(blockedText).not.toContain('finalization_pending_operations');
        expect(blockedContainer.findAll('.pa-memory-control-center__finalization')[0]?.open).toBe(true);
        expect(blockedContainer.findAll('p').some((node) => node.attrs.role === 'status')).toBe(true);
    });

    it.each([
        'governed_cutover_incomplete',
        'finalization_not_available',
        'finalization_confirmation_stale',
        'finalization_state_changed',
    ])('keeps an inactive empty finalization collapsed for %s', async (blockedReason) => {
        const plugin = makePlugin({ debug: false });
        plugin.getMemoryControlCenterSnapshot.mockResolvedValue({
            generatedAt: '2026-07-10T08:00:00.000Z',
            noteMemory: { enabled: false, status: 'disabled' },
            vaultInsights: { enabled: false, status: 'disabled' },
            profile: { enabled: false, status: 'disabled', itemCount: 0 },
            durable: { activeCount: 0, pausedCount: 0, staleCount: 0 },
            boundary: {
                vaultScoped: true,
                deviceLocalProven: false,
                explanationKey: 'plugin.settings.memoryControlCenter.boundary.compatibility',
            },
            governanceMode: 'effect_based',
            compatibilityFinalization: {
                phase: 'compatibility',
                eligible: false,
                legacyRecordCount: 0,
                legacyMemoryQueueCount: 0,
                warningCode: 'other_devices_may_still_depend_on_legacy_data',
                blockedReason,
            },
            items: [],
            recentChanges: [],
            degradedSources: [],
        } as never);
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const containerEl = new MockContainerEl('div');
        tab.containerEl = containerEl as never;

        tab.display();
        await Promise.resolve();
        await Promise.resolve();

        const finalization = containerEl.findAll('.pa-memory-control-center__finalization')[0];
        expect(finalization.open).toBe(false);
        expect(finalization.findAll('.pa-memory-control-center__warning')).toHaveLength(0);
        expect(plugin.getMemoryFinalizationStatusMessage).not.toHaveBeenCalled();
    });

    it.each([
        'legacy_source_reconciliation_required',
        'legacy_source_verification_failed',
    ])('expands an empty finalization when %s requires attention', async (blockedReason) => {
        const plugin = makePlugin({ debug: false });
        plugin.getMemoryControlCenterSnapshot.mockResolvedValue({
            generatedAt: '2026-07-10T08:00:00.000Z',
            noteMemory: { enabled: false, status: 'disabled' },
            vaultInsights: { enabled: false, status: 'disabled' },
            profile: { enabled: false, status: 'disabled', itemCount: 0 },
            durable: { activeCount: 0, pausedCount: 0, staleCount: 0 },
            boundary: {
                vaultScoped: true,
                deviceLocalProven: false,
                explanationKey: 'plugin.settings.memoryControlCenter.boundary.compatibility',
            },
            governanceMode: 'effect_based',
            compatibilityFinalization: {
                phase: 'compatibility',
                eligible: false,
                legacyRecordCount: 0,
                legacyMemoryQueueCount: 0,
                warningCode: 'other_devices_may_still_depend_on_legacy_data',
                blockedReason,
            },
            items: [],
            recentChanges: [],
            degradedSources: [],
        } as never);
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const containerEl = new MockContainerEl('div');
        tab.containerEl = containerEl as never;

        tab.display();
        await Promise.resolve();
        await Promise.resolve();

        const finalization = containerEl.findAll('.pa-memory-control-center__finalization')[0];
        expect(finalization.open).toBe(true);
        expect(finalization.findAll('.pa-memory-control-center__warning')).toHaveLength(1);
        expect(plugin.getMemoryFinalizationStatusMessage).toHaveBeenCalledWith(blockedReason);
    });

    it('shares one Memory snapshot between management and recovery, expanding only active recovery work', async () => {
        const plugin = makePlugin({ debug: false });
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const containerEl = new MockContainerEl('div');
        tab.containerEl = containerEl as never;

        tab.display();
        await Promise.resolve();
        await Promise.resolve();

        const body = containerEl.findAll('.pa-memory-control-center__body')[0];
        const recent = body.findAll('.pa-memory-control-center__recent')[0];
        const recovery = settingsDetailPanel(containerEl, 'memory-maintenance')!
            .findAll('.pa-memory-control-center__recovery')[0];
        expect(recovery.tagName).toBe('details');
        expect(recovery.open).toBe(false);
        expect(recent).toBeDefined();
        expect(body.findAll('.pa-memory-control-center__recovery')).toHaveLength(0);
        expect(plugin.getMemoryControlCenterSnapshot).toHaveBeenCalledTimes(1);

        plugin.getMemoryControlCenterSnapshot.mockResolvedValue({
            generatedAt: '2026-07-10T08:00:00.000Z',
            noteMemory: { enabled: false, status: 'disabled' },
            vaultInsights: { enabled: false, status: 'disabled' },
            profile: { enabled: false, status: 'disabled', itemCount: 0 },
            durable: { activeCount: 0, pausedCount: 0, staleCount: 0 },
            boundary: {
                vaultScoped: true,
                deviceLocalProven: false,
                explanationKey: 'plugin.settings.memoryControlCenter.boundary.compatibility',
            },
            governanceMode: 'effect_based',
            compatibilityRollback: {
                phase: 'rolling_back',
                eligible: true,
                legacyRecordCount: 1,
                legacyMemoryQueueCount: 0,
            },
            items: [],
            recentChanges: [],
            degradedSources: [],
        } as never);
        tab.display();
        await Promise.resolve();
        await Promise.resolve();

        expect(containerEl.findAll('.pa-memory-control-center__recovery')[0]?.open).toBe(true);
    });


    it('does not rerender Settings when a Memory action finishes after close', async () => {
        let resolveAction!: (value: { ok: boolean; message: string }) => void;
        const actionPending = new Promise<{ ok: boolean; message: string }>((resolve) => {
            resolveAction = resolve;
        });
        const plugin = makePlugin({ debug: false });
        plugin.runMemoryControlCenterAction.mockReturnValue(actionPending);
        plugin.getMemoryControlCenterSnapshot.mockResolvedValue({
            generatedAt: '2026-07-10T08:00:00.000Z',
            noteMemory: { enabled: false, status: 'disabled' },
            vaultInsights: { enabled: false, status: 'disabled' },
            profile: { enabled: false, status: 'disabled', itemCount: 0 },
            durable: { activeCount: 1, pausedCount: 0, staleCount: 0 },
            boundary: {
                vaultScoped: true,
                deviceLocalProven: true,
                explanationKey: 'plugin.settings.memoryControlCenter.boundary.deviceLocal',
            },
            governanceMode: 'effect_based',
            items: [{
                id: 'claim-close-race',
                claimId: 'claim-close-race',
                label: 'Keep answers concise.',
                origin: 'user_profile',
                authority: 'explicit_user',
                scopeLabel: 'Test vault',
                effect: 'future_answers',
                lifecycle: 'active',
                provenance: [{ kind: 'conversation', conversationId: 'conversation-close-race' }],
                supportedActions: ['pause_use'],
            }],
            recentChanges: [],
            degradedSources: [],
        } as never);
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const containerEl = new MockContainerEl('div');
        tab.containerEl = containerEl as never;
        tab.display();
        await Promise.resolve();
        await Promise.resolve();
        const displaySpy = jest.spyOn(tab, 'display');
        displaySpy.mockClear();

        containerEl.findAll('button')
            .find((button) => button.textContent === 'Pause use')
            ?.dispatchEvent('click');
        await Promise.resolve();
        tab.hide();
        resolveAction({ ok: true, message: 'Paused' });
        for (let index = 0; index < 6; index += 1) await Promise.resolve();

        expect(displaySpy).not.toHaveBeenCalled();
    });

    it('invalidates a late Memory action navigation after Back and same-detail reentry', async () => {
        let resolveAction!: (value: { ok: boolean; message: string }) => void;
        const actionPending = new Promise<{ ok: boolean; message: string }>((resolve) => {
            resolveAction = resolve;
        });
        const plugin = makePlugin({ debug: false });
        plugin.runMemoryControlCenterAction.mockReturnValue(actionPending);
        plugin.getMemoryControlCenterSnapshot.mockResolvedValue({
            generatedAt: '2026-07-10T08:00:00.000Z',
            noteMemory: { enabled: false, status: 'disabled' },
            vaultInsights: { enabled: false, status: 'disabled' },
            profile: { enabled: false, status: 'disabled', itemCount: 0 },
            durable: { activeCount: 1, pausedCount: 0, staleCount: 0 },
            boundary: {
                vaultScoped: true,
                deviceLocalProven: true,
                explanationKey: 'plugin.settings.memoryControlCenter.boundary.deviceLocal',
            },
            governanceMode: 'effect_based',
            items: [{
                id: 'claim-navigation-race',
                claimId: 'claim-navigation-race',
                label: 'Keep answers concise.',
                origin: 'user_profile',
                authority: 'explicit_user',
                scopeLabel: 'Test vault',
                effect: 'future_answers',
                lifecycle: 'active',
                provenance: [{ kind: 'conversation', conversationId: 'conversation-navigation-race' }],
                supportedActions: ['pause_use'],
            }],
            recentChanges: [],
            degradedSources: [],
        } as never);
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const container = new MockContainerEl('div');
        tab.containerEl = container as never;
        tab.display();
        await settleSettingsCallbacks();

        const memory = openSettingsPage(container, 'memory');
        openSettingsPage(container, 'memory-management', 'memory');
        const management = settingsDetailPanel(container, 'memory-management')!;
        const detailPage = container.findAll('.pa-settings-detail-page')[0]!;
        expect(management.hidden).toBe(false);
        management.findAll('button')
            .find((button) => button.textContent === 'Pause use')
            ?.dispatchEvent('click');
        await Promise.resolve();
        expect(plugin.runMemoryControlCenterAction).toHaveBeenCalledTimes(1);

        settingsBack(container);
        expect(memory.hidden).toBe(false);
        expect(management.hidden).toBe(true);
        openSettingsPage(container, 'memory-management', 'memory');
        expect(detailPage.hidden).toBe(false);

        resolveAction({ ok: true, message: 'Paused' });
        await settleSettingsCallbacks();

        expect(detailPage.hidden).toBe(false);
        const currentTarget = container.findAll('.pa-memory-control-center__item')
            .find((item) => item.dataset.paMemoryTargetId === 'claim-navigation-race');
        expect(currentTarget?.focus).not.toHaveBeenCalled();
    });

    it.each([
        ['returned ok:false', false],
        ['rejected promise', true],
    ] as const)('restores the original Memory action button after late failure: %s', async (_kind, rejects) => {
        let resolveAction!: (value: { ok: boolean; message: string }) => void;
        let rejectAction!: (reason?: unknown) => void;
        const actionPending = new Promise<{ ok: boolean; message: string }>((resolve, reject) => {
            resolveAction = resolve;
            rejectAction = reject;
        });
        let settleRetry!: (value: { ok: boolean; message: string }) => void;
        const retryPending = new Promise<{ ok: boolean; message: string }>((resolve) => {
            settleRetry = resolve;
        });
        const plugin = makePlugin({ debug: false });
        plugin.runMemoryControlCenterAction
            .mockReturnValueOnce(actionPending)
            .mockImplementationOnce(() => retryPending);
        plugin.getMemoryControlCenterSnapshot.mockResolvedValue({
            generatedAt: '2026-07-10T08:00:00.000Z',
            noteMemory: { enabled: false, status: 'disabled' },
            vaultInsights: { enabled: false, status: 'disabled' },
            profile: { enabled: false, status: 'disabled', itemCount: 0 },
            durable: { activeCount: 1, pausedCount: 0, staleCount: 0 },
            boundary: {
                vaultScoped: true,
                deviceLocalProven: true,
                explanationKey: 'plugin.settings.memoryControlCenter.boundary.deviceLocal',
            },
            governanceMode: 'effect_based',
            items: [{
                id: 'claim-retry-navigation-race',
                claimId: 'claim-retry-navigation-race',
                label: 'Keep answers concise.',
                origin: 'user_profile',
                authority: 'explicit_user',
                scopeLabel: 'Test vault',
                effect: 'future_answers',
                lifecycle: 'active',
                provenance: [{ kind: 'conversation', conversationId: 'conversation-retry-navigation-race' }],
                supportedActions: ['pause_use'],
            }],
            recentChanges: [],
            degradedSources: [],
        } as never);
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const container = new MockContainerEl('div');
        tab.containerEl = container as never;
        tab.display();
        await settleSettingsCallbacks();

        const memory = openSettingsPage(container, 'memory');
        openSettingsPage(container, 'memory-management', 'memory');
        const management = settingsDetailPanel(container, 'memory-management')!;
        const detailPage = container.findAll('.pa-settings-detail-page')[0]!;
        const button = management.findAll('button')
            .find((candidate) => candidate.textContent === 'Pause use')!;
        button.dispatchEvent('click');
        await Promise.resolve();
        expect(plugin.runMemoryControlCenterAction).toHaveBeenCalledTimes(1);
        expect(button.disabled).toBe(true);

        settingsBack(container);
        expect(memory.hidden).toBe(false);
        openSettingsPage(container, 'memory-management', 'memory');
        expect(detailPage.hidden).toBe(false);

        if (rejects) rejectAction(new Error('first storage attempt failed'));
        else resolveAction({ ok: false, message: 'First attempt did not complete.' });
        await settleSettingsCallbacks();

        expect(button.disabled).toBe(false);
        expect(button.focus).not.toHaveBeenCalled();
        expect(detailPage.hidden).toBe(false);
        const currentTarget = container.findAll('.pa-memory-control-center__item')
            .find((item) => item.dataset.paMemoryTargetId === 'claim-retry-navigation-race');
        expect(currentTarget?.focus).not.toHaveBeenCalled();

        button.dispatchEvent('click');
        await Promise.resolve();
        expect(plugin.runMemoryControlCenterAction).toHaveBeenCalledTimes(2);
        expect(button.disabled).toBe(true);
        settleRetry({ ok: false, message: 'Retry attempt did not complete.' });
        await settleSettingsCallbacks();
    });

    it('keeps the user current detail when a pending exact Memory target is late and missing', async () => {
        const plugin = makePlugin({ debug: false });
        type MemorySnapshot = Awaited<ReturnType<typeof plugin.getMemoryControlCenterSnapshot>>;
        let resolveSnapshot!: (value: MemorySnapshot) => void;
        plugin.getMemoryControlCenterSnapshot.mockImplementationOnce(
            () => new Promise<MemorySnapshot>((resolve) => { resolveSnapshot = resolve; }),
        );
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const container = new MockContainerEl('div');
        tab.containerEl = container as never;
        tab.display();

        openSettingsPage(container, 'graph-options');
        tab.openGroup('memory-personalization', 'missing-claim-navigation-id', { external: true });
        const management = settingsDetailPanel(container, 'memory-management')!;
        const managementHeading = container.querySelector('.pa-settings-detail-page__header')!.querySelector('h2')!;
        expect(management.hidden).toBe(false);
        expect((tab as unknown as { pendingMemoryControlCenterTargetId: unknown })
            .pendingMemoryControlCenterTargetId).toBe('missing-claim-navigation-id');

        settingsBack(container);
        openSettingsPage(container, 'graph-options');
        const graph = settingsDetailPanel(container, 'graph-options')!;
        expect(graph.hidden).toBe(false);
        expect(management.hidden).toBe(true);

        resolveSnapshot(await plugin.getMemoryControlCenterSnapshot());
        await settleSettingsCallbacks();

        expect(graph.hidden).toBe(false);
        expect(management.hidden).toBe(true);
        expect(managementHeading.focus).not.toHaveBeenCalled();
        expect((tab as unknown as { pendingMemoryControlCenterTargetId: unknown })
            .pendingMemoryControlCenterTargetId).toBeNull();
    });

    it('does not rerender Settings when finalization finishes after close', async () => {
        const globalObj = globalThis as typeof globalThis & { __paConfirmDecision?: boolean };
        globalObj.__paConfirmDecision = true;
        let resolveFinalization!: (value: { ok: boolean; message: string }) => void;
        const finalizationPending = new Promise<{ ok: boolean; message: string }>((resolve) => {
            resolveFinalization = resolve;
        });
        try {
            const plugin = makePlugin({ debug: false });
            plugin.finalizeMemoryGovernance.mockReturnValue(finalizationPending);
            plugin.getMemoryControlCenterSnapshot.mockResolvedValue({
                generatedAt: '2026-07-10T08:00:00.000Z',
                noteMemory: { enabled: false, status: 'disabled' },
                vaultInsights: { enabled: false, status: 'disabled' },
                profile: { enabled: false, status: 'disabled', itemCount: 0 },
                durable: { activeCount: 0, pausedCount: 0, staleCount: 0 },
                boundary: {
                    vaultScoped: true,
                    deviceLocalProven: false,
                    explanationKey: 'plugin.settings.memoryControlCenter.boundary.compatibility',
                },
                governanceMode: 'effect_based',
                compatibilityFinalization: {
                    phase: 'compatibility',
                    eligible: true,
                    confirmationToken: 'confirmation-token',
                    legacyRecordCount: 1,
                    legacyMemoryQueueCount: 0,
                    warningCode: 'other_devices_may_still_depend_on_legacy_data',
                    requiresFreshRestoreProof: true,
                },
                items: [],
                recentChanges: [],
                degradedSources: [],
            } as never);
            const tab = new SettingTab(makeMockApp() as never, plugin as never);
            const containerEl = new MockContainerEl('div');
            tab.containerEl = containerEl as never;
            tab.display();
            await Promise.resolve();
            await Promise.resolve();
            const displaySpy = jest.spyOn(tab, 'display');
            displaySpy.mockClear();
            expect(containerEl.findAll('p').some((element) => (
                element.textContent.includes('The previous recovery window ended')
            ))).toBe(true);

            containerEl.findAll('button')
                .find((button) => button.textContent === 'Finish setup on this device')
                ?.dispatchEvent('click');
            for (let index = 0; index < 4; index += 1) await Promise.resolve();
            expect(plugin.finalizeMemoryGovernance).toHaveBeenCalledWith('confirmation-token');
            tab.hide();
            resolveFinalization({ ok: true, message: 'Complete' });
            for (let index = 0; index < 6; index += 1) await Promise.resolve();

            expect(displaySpy).not.toHaveBeenCalled();
        } finally {
            delete globalObj.__paConfirmDecision;
        }
    });

    it('does not start finalization when Settings closes while confirmation is pending', async () => {
        let resolveConfirmation!: (value: boolean) => void;
        const confirmationPending = new Promise<boolean>((resolve) => {
            resolveConfirmation = resolve;
        });
        (confirmUserAction as jest.Mock).mockImplementationOnce(() => confirmationPending);
        const plugin = makePlugin({ debug: false });
        plugin.getMemoryControlCenterSnapshot.mockResolvedValue({
            generatedAt: '2026-07-10T08:00:00.000Z',
            noteMemory: { enabled: false, status: 'disabled' },
            vaultInsights: { enabled: false, status: 'disabled' },
            profile: { enabled: false, status: 'disabled', itemCount: 0 },
            durable: { activeCount: 0, pausedCount: 0, staleCount: 0 },
            boundary: {
                vaultScoped: true,
                deviceLocalProven: false,
                explanationKey: 'plugin.settings.memoryControlCenter.boundary.compatibility',
            },
            governanceMode: 'effect_based',
            compatibilityFinalization: {
                phase: 'compatibility',
                eligible: true,
                confirmationToken: 'stale-confirmation-token',
                legacyRecordCount: 1,
                legacyMemoryQueueCount: 0,
                warningCode: 'other_devices_may_still_depend_on_legacy_data',
            },
            items: [],
            recentChanges: [],
            degradedSources: [],
        } as never);
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const containerEl = new MockContainerEl('div');
        tab.containerEl = containerEl as never;
        tab.display();
        await Promise.resolve();
        await Promise.resolve();

        containerEl.findAll('button')
            .find((button) => button.textContent === 'Finish setup on this device')
            ?.dispatchEvent('click');
        await Promise.resolve();
        expect(confirmUserAction).toHaveBeenCalledTimes(1);

        tab.hide();
        resolveConfirmation(true);
        for (let index = 0; index < 4; index += 1) await Promise.resolve();

        expect(plugin.finalizeMemoryGovernance).not.toHaveBeenCalled();
    });

    it('ignores a stale async overview result after Settings closes', async () => {
        let resolveSnapshot: ((value: unknown) => void) | undefined;
        const pending = new Promise((resolve) => { resolveSnapshot = resolve; });
        const plugin = makePlugin({ debug: true });
        plugin.getMemoryControlCenterSnapshot.mockReturnValue(pending as never);
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const containerEl = new MockContainerEl('div');
        tab.containerEl = containerEl as never;

        tab.display();
        tab.hide();
        resolveSnapshot?.({
            generatedAt: '2026-07-10T08:00:00.000Z',
            noteMemory: { enabled: false, status: 'disabled' },
            vaultInsights: { enabled: false, status: 'disabled' },
            profile: { enabled: false, status: 'disabled', itemCount: 0 },
            durable: { activeCount: 0, pausedCount: 0, staleCount: 0 },
            boundary: { vaultScoped: true, deviceLocalProven: false, explanationKey: 'compatibility' },
            items: [],
            degradedSources: [],
        });
        await Promise.resolve();
        await Promise.resolve();

        expect(containerEl.findAll('.pa-memory-control-center__cards')).toHaveLength(0);
        expect(containerEl.findAll('.pa-memory-control-center__loading')).toHaveLength(0);
    });

    it('keeps Memory management and maintenance separate from the primary preferences', () => {
        const tab = new SettingTab(makeMockApp() as never, makePlugin() as never);
        const container = new MockContainerEl('div');
        tab.containerEl = container as never;
        tab.display();
        const memory = openSettingsPage(container, 'memory');
        expect(memory.findAll('.pa-settings-nav').map(nav => nav.dataset.paDetail).sort())
            .toEqual(['ai-connections', 'memory-maintenance', 'memory-management', 'source-scope']);
        expect(container.findAll('h2').map(node => node.textContent)).not.toContain('Metadata Management');
        const records = getMockSettingRecords();
        const reset = records.find(row => row.name === pluginT('plugin.settings.memory.reset.name'));
        expect(settingsDetailPanel(container, 'memory-maintenance')?.findAll('div')).toContain(reset?.controlEl);
        expect(memory.findAll('div')).not.toContain(reset?.controlEl);
        expect(records.some(row => row.name === 'Featured image model' || row.name === 'Images per run')).toBe(false);
    });

    it('renders Quick Capture destination settings with safe defaults', async () => {
        const plugin = makePlugin();
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        tab.containerEl = new MockContainerEl('div') as never;

        tab.display();

        const records = getMockSettingRecords();
        const quickCaptureToggle = records.find((record) => record.name === 'Quick Capture')?.toggles[0];
        const destination = records.find((record) => record.name === 'Save captures to')?.dropdowns[0];
        const inboxPath = records.find((record) => record.name === 'Inbox note path')?.texts[0];
        const postProcessingToggle = records.find((record) => record.name === 'Prepare suggestions after saving')?.toggles[0];

        expect(quickCaptureToggle?.value).toBe(true);
        expect(destination?.value).toBe('daily');
        expect(destination?.options).toEqual([
            { value: 'daily', text: 'Record Note' },
            { value: 'inbox', text: 'Inbox note' },
            { value: 'current-file', text: 'Current file' },
        ]);
        expect(inboxPath?.value).toBe('Inbox/Quick Capture.md');
        expect(postProcessingToggle?.value).toBe(false);

        destination?.onChange?.('current-file');
        inboxPath?.onChange?.('Captures/Inbox');
        await postProcessingToggle?.onChange?.(true);

        expect(plugin.settings.quickCapture.destination).toBe('current-file');
        expect(plugin.settings.quickCapture.inboxPath).toBe('Captures/Inbox.md');
        expect(plugin.settings.quickCapture.postProcessingEnabled).toBe(true);
    });

    it('normalizes Data Boundary settings with safe defaults', () => {
        expect(DATA_BOUNDARY_DEFAULTS.generatedNotePolicy).toBe('exclude-generated');
        expect(DATA_BOUNDARY_DEFAULTS.providerDisclosureReasons).toContain('broad_scope');
        expect(DATA_BOUNDARY_DEFAULTS.cleanupGroups).toEqual([
            'cache',
            'queue',
            'replay',
            'candidates',
            'confirmed_memory',
            'tombstones',
        ]);

        expect(mergeDataBoundarySettings({
            excludedFolders: [' private ', '', 'private', 'archive/sensitive'],
            excludedTags: [' sensitive ', 'sensitive', ''],
            generatedNotePolicy: 'bad-policy',
            providerDisclosureReasons: ['broad_scope', 'not-real'],
            cleanupGroups: ['cache', 'bad-group'],
        })).toEqual({
            excludedFolders: ['private', 'archive/sensitive'],
            excludedTags: ['sensitive'],
            generatedNotePolicy: 'exclude-generated',
            providerDisclosureReasons: ['broad_scope'],
            cleanupGroups: ['cache'],
        });
        expect(mergeDataBoundarySettings({
            generatedNotePolicy: 'ask',
        }).generatedNotePolicy).toBe('exclude-generated');
        expect(mergeDataBoundarySettings({
            generatedNotePolicy: 'include-generated',
        }).generatedNotePolicy).toBe('include-generated');
    });

    it('normalizes Context Pager settings with the M6-visible default enabled', () => {
        expect(CONTEXT_PAGER_DEFAULTS.enabled).toBe(true);
        expect(DEFAULT_SETTINGS.contextPager.enabled).toBe(true);
        expect(mergeContextPagerSettings(undefined).enabled).toBe(true);
        expect(mergeLoadedSettings({ contextPager: { enabled: false } }).contextPager.enabled).toBe(false);
    });

    it('retires the unused weekly scan switch while preserving maintenance action history', () => {
        expect(DEFAULT_SETTINGS.maintenanceReview).not.toHaveProperty('weeklyScanEnabled');
        expect(DEFAULT_SETTINGS.maintenanceReview.actionLog).toEqual([]);
        expect(mergeMaintenanceReviewSettings(undefined)).toEqual({ actionLog: [] });
        expect(mergeMaintenanceReviewSettings({ weeklyScanEnabled: 'yes' })).toEqual({ actionLog: [] });
        expect(mergeLoadedSettings({ maintenanceReview: { weeklyScanEnabled: true } }).maintenanceReview)
            .toEqual({ actionLog: [] });
        const merged = mergeMaintenanceReviewSettings({
            weeklyScanEnabled: true,
            actionLog: [
                {
                    id: 'act-1',
                    proposalId: 'maint-1',
                    reviewQueueItemId: 'rq-1',
                    actionType: 'move',
                    status: 'applied',
                    oldPath: 'Inbox/Quick Capture.md',
                    newPath: 'Notes/Quick Capture.md',
                    appliedAt: '2026-06-28T12:00:00.000Z',
                    sourceRefs: [{
                        path: 'Inbox/Quick Capture.md',
                        excerptHash: 'abc123',
                        whyShown: ['Inbox note'],
                        evidenceStrength: 'medium',
                    }],
                    dataBoundarySnapshotId: 'boundary',
                    undoStrategy: 'move_back',
                },
                {
                    id: 'raw-1',
                    proposalId: 'maint-raw',
                    actionType: 'move',
                    status: 'applied',
                    oldPath: 'Inbox/raw.md',
                    newPath: 'Notes/raw.md',
                    appliedAt: '2026-06-28T12:00:00.000Z',
                    sourceRefs: [{ path: 'Inbox/raw.md', excerpt: 'raw note text' }],
                    dataBoundarySnapshotId: 'boundary',
                    undoStrategy: 'move_back',
                },
            ],
        });
        expect(merged.actionLog).toHaveLength(1);
        expect(merged.actionLog[0]).toMatchObject({
            id: 'act-1',
            oldPath: 'Inbox/Quick Capture.md',
            newPath: 'Notes/Quick Capture.md',
        });
    });

    it('retires Quiet Recall config while preserving feedback defaults and data', () => {
        expect(DEFAULT_SETTINGS).not.toHaveProperty('weeklyReview');
        expect(DEFAULT_SETTINGS).not.toHaveProperty('quietRecall');
        expect(DEFAULT_SETTINGS.retrievalHabitProfile).toEqual({
            enabled: true,
            state: { aggregates: [] },
        });
        expect(mergeLoadedSettings({
            weeklyReview: { enabled: false, preparedReviewEnabled: true },
            quietRecall: { enabled: false, bubbleNudgesEnabled: true, quietRecallMode: 'on' },
            retrievalHabitProfile: {
                enabled: true,
                state: {
                    aggregates: [{
                        key: "relation:current",
                        signal: "quiet_recall_relation",
                        counts: { view: 1 },
                        updatedAt: "2026-06-29T12:00:00.000Z",
                    }],
                },
            },
        })).toMatchObject({
            retrievalHabitProfile: {
                enabled: true,
                state: {
                    aggregates: [{
                        key: "relation:current",
                        signal: "quiet_recall_relation",
                        counts: { view: 1 },
                        updatedAt: "2026-06-29T12:00:00.000Z",
                    }],
                },
            },
        });
        expect(mergeLoadedSettings({
            weeklyReview: { enabled: "yes", preparedReviewEnabled: "yes" },
            quietRecall: { enabled: "yes", bubbleNudgesEnabled: "yes", quietRecallMode: "yes" },
            retrievalHabitProfile: {
                enabled: "yes",
                state: {
                    aggregates: [{
                        key: "raw:path.md",
                        signal: "quiet_recall_relation",
                        counts: { view: "often" },
                        updatedAt: "2026-06-29T12:00:00.000Z",
                    }],
                },
            },
        })).toMatchObject({
            retrievalHabitProfile: {
                enabled: true,
                state: { aggregates: [] },
            },
        });
    });

    it('normalizes Saved Insight and Memory governance settings through local contracts', () => {
        const saved = mergeSavedInsightSettings({
            items: [{
                id: 'ins-1',
                type: 'theme',
                text: 'Pricing notes keep coming back.',
                origin: 'pa-generated',
                sourceRefs: [{ path: 'notes/current.md', excerptHash: 'abc123' }],
                whyShown: ['Recurring theme'],
                scope: { kind: 'current_note', paths: ['notes/current.md'] },
                status: 'active',
                influencePolicy: 'weak-only',
                createdAt: '2026-06-28T01:00:00.000Z',
                updatedAt: '2026-06-28T01:00:00.000Z',
            }, {
                id: 'ins-bad',
                type: 'theme',
                text: 'Missing source',
                origin: 'pa-generated',
                sourceRefs: [],
                whyShown: [],
                scope: { kind: 'custom' },
                status: 'active',
                influencePolicy: 'weak-only',
                createdAt: '2026-06-28T01:00:00.000Z',
                updatedAt: '2026-06-28T01:00:00.000Z',
            }],
        });
        const memory = mergeMemoryGovernanceSettings({
            records: [{
                id: 'mem-1',
                type: 'preference',
                lifecycle: 'active',
                sensitivity: 'low',
                summary: 'Prefers concise weekly planning.',
                sourceRefs: [{ path: 'notes/current.md', excerptHash: 'def456' }],
                scope: { kind: 'current_note', paths: ['notes/current.md'] },
                createdAt: '2026-06-28T01:00:00.000Z',
                updatedAt: '2026-06-28T01:00:00.000Z',
            }, {
                id: 'mem-bad',
                type: 'decision',
                lifecycle: 'active',
                sensitivity: 'low',
                summary: 'A decision without source should not load.',
                sourceRefs: [],
                scope: { kind: 'custom' },
                createdAt: '2026-06-28T01:00:00.000Z',
                updatedAt: '2026-06-28T01:00:00.000Z',
            }],
        });

        expect(saved.items).toHaveLength(1);
        expect(saved.items[0].id).toBe('ins-1');
        expect(memory.records).toHaveLength(1);
        expect(memory.records[0].id).toBe('mem-1');
    });

    it('renders Data Boundary settings without inactive cleanup placeholders', async () => {
        const plugin = makePlugin();
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        tab.containerEl = new MockContainerEl('div') as never;

        tab.display();

        const records = getMockSettingRecords();
        const excludedFolders = records.find((record) => record.name === 'Excluded folders')?.texts[0];
        const excludedTags = records.find((record) => record.name === 'Excluded tags')?.texts[0];
        const generatedNotes = records.find((record) => record.name === 'Generated notes')?.dropdowns[0];
        const providerDisclosure = records.find((record) => record.name === 'Provider disclosure');
        expect(excludedFolders?.value).toBe('.obsidian');
        expect(excludedTags?.value).toBe('');
        expect(generatedNotes?.value).toBe('exclude-generated');
        expect(generatedNotes?.options).toEqual([
            { value: 'exclude-generated', text: 'Skip generated notes' },
            { value: 'include-generated', text: 'Allow generated notes' },
        ]);
        expect(providerDisclosure?.desc).toContain('First-use Memory preparation is the quiet exception');
        expect(providerDisclosure?.desc).toContain('PA still asks');
        const unavailableCleanupRecords = [
            'Local cache', 'Review queue', 'Replay metadata',
            'Candidates', 'Confirmed Memory', 'Tombstones',
        ].map((name) => records.find((record) => record.name === name));
        expect(unavailableCleanupRecords.every((r) => r === undefined)).toBe(true);
        expect(records.find((record) => record.name === 'Memory cleanup and recovery')).toBeUndefined();

        excludedFolders?.onChange?.('private, archive/sensitive, private');
        excludedTags?.onChange?.('#sensitive, private');
        expect(plugin.settings.dataBoundary.excludedFolders).toEqual(DEFAULT_SETTINGS.dataBoundary.excludedFolders);
        expect(plugin.settings.dataBoundary.excludedTags).toEqual([]);
        expect(plugin.cancelActiveMemoryPreparation).not.toHaveBeenCalled();
        sourceScopeButton(records.find((row) => row.name === 'Excluded folders')!).dispatchEvent('click');
        sourceScopeButton(records.find((row) => row.name === 'Excluded tags')!).dispatchEvent('click');
        await generatedNotes?.onChange?.('include-generated');
        expect(plugin.saveSettingsPermissions).toHaveBeenCalledTimes(2);
        expect(plugin.settings.dataBoundary.generatedNotePolicy).toBe('exclude-generated');
        sourceScopeButton(records.find((row) => row.name === 'Generated notes')!).dispatchEvent('click');
        await settleSettingsCallbacks();

        expect(plugin.settings.dataBoundary.excludedFolders).toEqual(['private', 'archive/sensitive']);
        expect(plugin.settings.dataBoundary.excludedTags).toEqual(['sensitive', 'private']);
        expect(plugin.settings.dataBoundary.generatedNotePolicy).toBe('include-generated');
        expect(plugin.cancelActiveMemoryPreparation).toHaveBeenCalledTimes(2);
    });

    it('cancels active Memory before tightening the generated-note boundary', async () => {
        const plugin = makePlugin({
            dataBoundary: {
                ...DEFAULT_SETTINGS.dataBoundary,
                generatedNotePolicy: 'include-generated',
            },
        });
        plugin.cancelActiveMemoryPreparation.mockImplementation(() => {
            expect(plugin.settings.dataBoundary.generatedNotePolicy).toBe('include-generated');
        });
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        tab.containerEl = new MockContainerEl('div') as never;
        tab.display();
        const generatedNotes = getMockSettingRecords()
            .find((record) => record.name === 'Generated notes')?.dropdowns[0];

        await generatedNotes?.onChange?.('exclude-generated');
        expect(plugin.cancelActiveMemoryPreparation).not.toHaveBeenCalled();
        expect(plugin.settings.dataBoundary.generatedNotePolicy).toBe('include-generated');
        sourceScopeButton(getMockSettingRecords().find((row) => row.name === 'Generated notes')!).dispatchEvent('click');
        await settleSettingsCallbacks();

        expect(plugin.cancelActiveMemoryPreparation).toHaveBeenCalledTimes(1);
        expect(plugin.settings.dataBoundary.generatedNotePolicy).toBe('exclude-generated');
    });

    it('opens the Memory maintenance detail containing recovery from its Settings button', async () => {
        const plugin = makePlugin();
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const containerEl = new MockContainerEl('div');
        tab.containerEl = containerEl as never;
        tab.display();
        await Promise.resolve();
        await Promise.resolve();

        openSettingsPage(containerEl, 'memory');
        const detail = settingsDetailPanel(containerEl, 'memory-maintenance')!;
        expect(detail.hidden).toBe(true);
        openSettingsPage(containerEl, 'memory-maintenance', 'memory');
        expect(detail.hidden).toBe(false);
        expect(detail.findAll('.pa-memory-control-center__recovery').map(item => item.dataset.paMemoryTargetId))
            .toEqual(['memory-data-recovery']);
    });

    it('requires explicit confirmation before clearing local prevention markers', async () => {
        const plugin = makePlugin();
        plugin.getMemorySuppressionMarkerCount.mockReturnValue(2);
        plugin.clearMemorySuppressionMarkers.mockResolvedValue({
            ok: true,
            message: 'Cleared 2 prevention markers for this vault.',
            clearedCount: 2,
        });
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        tab.containerEl = new MockContainerEl('div') as never;
        tab.display();
        await Promise.resolve();
        await Promise.resolve();
        const action = getMockSettingRecords()
            .find((record) => record.name === 'Forgetting prevention for this vault')?.buttons[0];
        expect(action).toMatchObject({ disabled: false });

        setMockConfirmDecision(false);
        await action?.onClick?.();
        expect(plugin.clearMemorySuppressionMarkers).not.toHaveBeenCalled();

        setMockConfirmDecision(true);
        await action?.onClick?.();
        expect(plugin.clearMemorySuppressionMarkers).toHaveBeenCalledTimes(1);
    });

    it('offers verified compatibility rollback only after explicit confirmation', async () => {
        const plugin = makePlugin();
        plugin.getMemoryControlCenterSnapshot.mockResolvedValue({
            generatedAt: '2026-07-10T08:00:00.000Z',
            noteMemory: { enabled: false, status: 'disabled' },
            vaultInsights: { enabled: false, status: 'disabled' },
            profile: { enabled: false, status: 'disabled', itemCount: 0 },
            durable: { activeCount: 1, pausedCount: 0, staleCount: 0 },
            boundary: {
                vaultScoped: true,
                deviceLocalProven: false,
                explanationKey: 'plugin.settings.memoryControlCenter.boundary.compatibility',
            },
            governanceMode: 'effect_based',
            compatibilityRollback: {
                phase: 'compatibility',
                eligible: true,
                legacyRecordCount: 1,
                legacyMemoryQueueCount: 1,
                rollbackExpiresAt: '2026-07-17T08:00:00.000Z',
            },
            items: [],
            recentChanges: [],
            degradedSources: [],
        } as never);
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        tab.containerEl = new MockContainerEl('div') as never;
        tab.display();
        await Promise.resolve();
        await Promise.resolve();
        const action = getMockSettingRecords()
            .find((record) => record.name === 'Restore the previous compatible Memory')?.buttons[0];
        expect(action).toMatchObject({ disabled: false, text: 'Restore compatible Memory' });

        setMockConfirmDecision(false);
        await action?.onClick?.();
        expect(plugin.rollbackMemoryGovernance).not.toHaveBeenCalled();

        setMockConfirmDecision(true);
        const display = jest.spyOn(tab, 'display');
        plugin.rollbackMemoryGovernance.mockImplementationOnce(async () => {
            plugin.settings.confirmedMemoryCount = 30;
            plugin.getMemoryGovernanceUiMode.mockReturnValue('legacy_threshold');
            return { ok: true, message: 'Compatible Memory was restored for this vault.' };
        });
        await action?.onClick?.();
        expect(plugin.rollbackMemoryGovernance).toHaveBeenCalledTimes(1);
        expect(display).not.toHaveBeenCalled();
        const liveAutoSetting = getMockSettingRecords().find((row) => row.name === 'Remember trusted suggestions automatically'
            && row.controlEl?.isConnected);
        expect(liveAutoSetting?.toggles[0].onChange).toBeDefined();
    });

    it('keeps prevention-marker cleanup failure contained in the canonical Settings control', async () => {
        const { Notice } = jest.requireMock('obsidian') as { Notice: jest.Mock };
        Notice.mockClear();
        const plugin = makePlugin();
        plugin.getMemorySuppressionMarkerCount.mockReturnValue(1);
        plugin.clearMemorySuppressionMarkers.mockRejectedValue(new Error('repository unavailable'));
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        tab.containerEl = new MockContainerEl('div') as never;
        tab.display();
        await Promise.resolve();
        await Promise.resolve();
        const action = getMockSettingRecords()
            .find((record) => record.name === 'Forgetting prevention for this vault')?.buttons[0];

        setMockConfirmDecision(true);
        await action?.onClick?.();

        expect(plugin.log).toHaveBeenCalledWith(
            'Memory prevention-marker cleanup failed',
            expect.any(Error),
        );
        expect(Notice).toHaveBeenCalledWith(
            'Forgetting prevention markers are not available right now.',
            6000,
        );
    });

    it('does not rerender Settings when prevention-marker cleanup finishes after close', async () => {
        let resolveCleanup!: (value: { ok: boolean; message: string; clearedCount: number }) => void;
        const cleanupPending = new Promise<{ ok: boolean; message: string; clearedCount: number }>((resolve) => {
            resolveCleanup = resolve;
        });
        const plugin = makePlugin();
        plugin.getMemorySuppressionMarkerCount.mockReturnValue(1);
        plugin.clearMemorySuppressionMarkers.mockReturnValue(cleanupPending);
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        tab.containerEl = new MockContainerEl('div') as never;
        tab.display();
        await Promise.resolve();
        await Promise.resolve();
        const displaySpy = jest.spyOn(tab, 'display');
        displaySpy.mockClear();
        const action = getMockSettingRecords()
            .find((record) => record.name === 'Forgetting prevention for this vault')?.buttons[0];

        setMockConfirmDecision(true);
        const run = action?.onClick?.();
        for (let index = 0; index < 3; index += 1) await Promise.resolve();
        expect(plugin.clearMemorySuppressionMarkers).toHaveBeenCalledTimes(1);
        tab.hide();
        resolveCleanup({ ok: true, message: 'Cleared.', clearedCount: 1 });
        await run;

        expect(displaySpy).not.toHaveBeenCalled();
    });

    it('does not rerender Settings when compatibility rollback finishes after close', async () => {
        let resolveRollback!: (value: { ok: boolean; message: string }) => void;
        const rollbackPending = new Promise<{ ok: boolean; message: string }>((resolve) => {
            resolveRollback = resolve;
        });
        const plugin = makePlugin();
        plugin.rollbackMemoryGovernance.mockReturnValue(rollbackPending);
        plugin.getMemoryControlCenterSnapshot.mockResolvedValue({
            generatedAt: '2026-07-10T08:00:00.000Z',
            noteMemory: { enabled: false, status: 'disabled' },
            vaultInsights: { enabled: false, status: 'disabled' },
            profile: { enabled: false, status: 'disabled', itemCount: 0 },
            durable: { activeCount: 1, pausedCount: 0, staleCount: 0 },
            boundary: {
                vaultScoped: true,
                deviceLocalProven: false,
                explanationKey: 'plugin.settings.memoryControlCenter.boundary.compatibility',
            },
            governanceMode: 'effect_based',
            compatibilityRollback: {
                phase: 'compatibility',
                eligible: true,
                legacyRecordCount: 1,
                legacyMemoryQueueCount: 1,
            },
            items: [],
            recentChanges: [],
            degradedSources: [],
        } as never);
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        tab.containerEl = new MockContainerEl('div') as never;
        tab.display();
        await Promise.resolve();
        await Promise.resolve();
        const displaySpy = jest.spyOn(tab, 'display');
        displaySpy.mockClear();
        const action = getMockSettingRecords()
            .find((record) => record.name === 'Restore the previous compatible Memory')?.buttons[0];

        setMockConfirmDecision(true);
        const run = action?.onClick?.();
        for (let index = 0; index < 3; index += 1) await Promise.resolve();
        expect(plugin.rollbackMemoryGovernance).toHaveBeenCalledTimes(1);
        tab.hide();
        resolveRollback({ ok: true, message: 'Restored.' });
        await run;

        expect(displaySpy).not.toHaveBeenCalled();
    });

    it('requires explicit opt-in and supports clearing local recall preferences', async () => {
        const plugin = makePlugin({
            retrievalHabitProfile: {
                enabled: false,
                state: {
                    aggregates: [{
                        key: 'relation:related',
                        signal: 'quiet_recall_relation',
                        counts: { accept: 1 },
                        updatedAt: '2026-06-29T12:00:00.000Z',
                        windowStart: '2026-06-29',
                        windowDays: 1,
                    }],
                },
            },
        });
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        tab.containerEl = new MockContainerEl('div') as never;

        tab.display();

        const records = getMockSettingRecords();
        const improveRecall = records.find((record) => record.name === 'Improve recall locally')?.toggles[0];
        const clearProfile = records.find((record) => record.name === 'Clear local recall preferences')?.buttons[0];
        expect(improveRecall?.value).toBe(false);
        expect(clearProfile?.text).toBe('Clear');
        expect(clearProfile?.disabled).toBe(false);

        (globalThis as typeof globalThis & { __paConfirmDecision?: boolean }).__paConfirmDecision = false;
        await improveRecall?.onChange?.(true);
        expect(plugin.settings.retrievalHabitProfile.enabled).toBe(false);

        (globalThis as typeof globalThis & { __paConfirmDecision?: boolean }).__paConfirmDecision = true;
        await improveRecall?.onChange?.(true);
        expect(plugin.settings.retrievalHabitProfile.enabled).toBe(true);

        await clearProfile?.onClick?.();
        expect(plugin.settings.retrievalHabitProfile.state.aggregates).toEqual([]);
        expect(plugin.settings.retrievalHabitProfile.state.clearedAt).toEqual(expect.any(String));
        expect(plugin.saveSettings).toHaveBeenCalled();
    });

    it('renders Legal links from the plugin version without terms placeholders', () => {
        const globalWithWindow = globalThis as unknown as {
            window?: Pick<Window, 'open'>;
        };
        const originalWindow = globalWithWindow.window;
        const openMock = jest.fn((
            _url?: string | URL,
            _target?: string,
            _features?: string,
        ): Window | null => null);
        Object.defineProperty(globalThis, 'window', {
            configurable: true,
            writable: true,
            value: { open: openMock },
        });
        const plugin = makePlugin();
        plugin.manifest.version = '9.9.9-test.1';
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        tab.containerEl = new MockContainerEl('div') as never;
        try {
            tab.display();

            const legalLinks = buildPaLegalLinks(plugin.manifest.version);
            for (const url of Object.values(legalLinks)) {
                expect(url).toContain('9.9.9-test.1');
                expect(url).not.toContain('2.8.0');
            }

            const records = getMockSettingRecords();
            const names = records.map((record) => record.name);
            expect(names).toEqual(expect.arrayContaining([
                'Source code',
                'Source archive',
                'License',
                'Notices',
                'Third-party notices',
                'Bundled font license',
                'Network and privacy disclosure',
            ]));
            expect(names).not.toContain('Terms');
            expect(names).not.toContain('Privacy Policy');

            const expectedLinks = new Map([
                ['Source code', legalLinks.source],
                ['Source archive', legalLinks.sourceArchive],
                ['License', legalLinks.license],
                ['Notices', legalLinks.notice],
                ['Third-party notices', legalLinks.thirdPartyNotices],
                ['Network and privacy disclosure', legalLinks.networkPrivacyEn],
            ]);

            for (const [name, expectedUrl] of expectedLinks) {
                const button = records.find((record) => record.name === name)?.buttons[0];
                expect(button?.text).toBe('Open');
                button?.onClick?.();
                expect(openMock).toHaveBeenLastCalledWith(expectedUrl, '_blank', 'noopener,noreferrer');
            }
            expect(openMock).toHaveBeenCalledTimes(expectedLinks.size);
            const fontLicenseButton = records.find(
                (record) => record.name === 'Bundled font license',
            )?.buttons[0];
            expect(fontLicenseButton?.text).toBe('View');
            expect(BUNDLED_SHARE_CARD_FONT_LICENSE_TEXT).toContain(
                "SIL OPEN FONT LICENSE Version 1.1",
            );
            const normalizedFontLicense = BUNDLED_SHARE_CARD_FONT_LICENSE_TEXT
                .replace(/\s+/gu, " ");
            expect(normalizedFontLicense).toContain(
                "provided that each copy contains the above copyright notice and this license",
            );
            expect(BUNDLED_SHARE_CARD_FONT_LICENSE_TEXT).toContain(
                "THE FONT SOFTWARE IS PROVIDED \"AS IS\"",
            );
        } finally {
            if (originalWindow) {
                Object.defineProperty(globalThis, 'window', {
                    configurable: true,
                    writable: true,
                    value: originalWindow,
                });
            } else {
                Reflect.deleteProperty(globalWithWindow, 'window');
            }
        }
    });

    it('keeps image default preferences editable when the current image connection is unavailable', () => {
        const plugin = makePlugin({
            aiProvider: 'qwen',
            baseURL: 'https://my-proxy.example.com/v1',
        });
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const container = new MockContainerEl('div');
        tab.containerEl = container as never;
        tab.display();

        const images = openSettingsPage(container, 'image-defaults');
        const editor = images.querySelector('.pa-featured-image-options')!;
        expect(editor.findAll('select').map(control => control.value))
            .toEqual([plugin.settings.featuredImageModel, String(plugin.settings.numFeaturedImages)]);
        expect(editor.querySelector('input')?.attrs['aria-label']).toBe(pluginT('plugin.settings.featuredImage.path.name'));
        expect(container.findAll('p').some((node) => node.textContent
            === pluginT('plugin.settings.imageGeneration.connection.unavailable'))).toBe(true);
        expect(plugin.openFeaturedImageOptions).not.toHaveBeenCalled();
    });

    it('keeps Debug in Advanced and statistics sync inside the Statistics detail', () => {
        const plugin = makePlugin();
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const container = new MockContainerEl('div');
        tab.containerEl = container as never;
        tab.display();

        const records = getMockSettingRecords();
        const debugRecord = records.find((record) => record.name === 'Debug');
        expect(debugRecord).toBeDefined();
        openSettingsPage(container, 'statistics');
        expect(container.findAll('.pa-settings-detail-page')[0]?.hidden).toBe(false);
        const panel = settingsDetailPanel(container, 'statistics')!;
        expect(panel.hidden).toBe(false);
        const sync = records.find((record) => record.name === pluginT('plugin.settings.statistics.sync.name'))!;
        expect(panel.findAll('div')).toContain(sync.controlEl);
        expect(sync.desc).toContain('writing history can sync across devices');
        expect(sync.desc).toContain('ongoing Git changes from synced history');
        expect(sync.desc).not.toMatch(/jsonl|v2|shard|indexeddb|deviceid/i);
    });

    it('summarizes saved semantics and cached Key state without reading secrets', () => {
        const connections: AIConnectionsSettings = {
            schemaVersion: 1,
            connections: [
                { ...createConnectionDefaults('openai'), id: 'work', name: 'OpenAI Work', secretRef: 'work-key', revision: 0 },
                { ...createConnectionDefaults('openai'), id: 'personal', name: 'OpenAI Personal', secretRef: 'personal-key', revision: 0 },
            ],
            defaultConnectionId: 'personal',
            bindings: { chat: { mode: 'connection', connectionId: 'work' }, embedding: { mode: 'inherit' }, image: { mode: 'inherit' } },
            memorySelection: { revision: 'saved', cause: 'configuration-change' }, migrationVersion: 1,
        };
        const plugin = makePlugin({ aiProvider: 'qwen', aiProviderPreset: 'qwen', aiConnections: connections });
        const getAIConnectionTokenState = jest.fn((id: string) => id === 'work' ? 'present' : 'unknown');
        const controller = plugin.getAIConnectionsController();
        Object.assign(controller, { getAIConnectionTokenState });
        const app = makeMockApp();
        const tab = new SettingTab(app as never, plugin as never);
        const container = new MockContainerEl('div');
        tab.containerEl = container as never;
        tab.display();
        const summary = () => settingsNav(container, 'ai-connections').querySelector('.pa-settings-nav__desc')!.textContent;
        expect(summary()).toContain('OpenAI Work');
        expect(summary()).toContain(connections.connections[0].models.chat!);
        expect(summary()).not.toContain(pluginT('plugin.settings.summary.token.unknown'));
        expect(summary()).not.toContain('OpenAI Personal');
        connections.bindings.chat = { mode: 'inherit' };
        tab.display();
        expect(summary()).toContain('OpenAI Personal');
        expect(summary()).toContain(pluginT('plugin.settings.summary.token.unknown'));
        expect(summary()).not.toContain('OpenAI Work');
        expect(getAIConnectionTokenState).toHaveBeenCalledWith('work');
        expect(getAIConnectionTokenState).toHaveBeenCalledWith('personal');
        expect(plugin.getAPITokenCacheState).not.toHaveBeenCalled();
        expect(app.secretStorage.getSecret).not.toHaveBeenCalled();
    });

    it('distinguishes explicit unconfigured purposes from all-inherit and guards invalid schemas', () => {
        const connections: AIConnectionsSettings = {
            schemaVersion: 1,
            connections: [
                { ...createConnectionDefaults('openai'), id: 'work', name: 'OpenAI Work', secretRef: 'work-key', revision: 0 },
            ],
            defaultConnectionId: 'work',
            bindings: { chat: { mode: 'inherit' }, embedding: { mode: 'inherit' }, image: { mode: 'unconfigured' } },
            memorySelection: { revision: 'saved', cause: 'configuration-change' }, migrationVersion: 1,
        };
        const plugin = makePlugin({ aiConnections: connections });
        const app = makeMockApp();
        const tab = new SettingTab(app as never, plugin as never);
        const container = new MockContainerEl('div');
        tab.containerEl = container as never;
        tab.display();
        const summary = () => settingsNav(container, 'ai-connections').querySelector('.pa-settings-nav__desc')!.textContent;
        expect(summary()).toContain('OpenAI Work');
        expect(summary()).not.toContain(pluginT('plugin.settings.connections.unconfigured'));
        connections.bindings.chat = { mode: 'unconfigured' };
        tab.display();
        expect(summary()).toContain(pluginT('plugin.settings.connections.issue.connection_unconfigured'));
        expect(summary()).not.toContain('OpenAI Work');

        (plugin.settings as { aiConnections?: unknown }).aiConnections = { schemaVersion: 2 };
        tab.display();
        expect(summary()).toBe(pluginT('plugin.settings.connections.invalid'));
        expect(app.secretStorage.getSecret).not.toHaveBeenCalled();
    });

    it('opens one guarded API token modal without programmatic focus', async () => {
        const plugin = makePlugin({ imageGenerationConnectionMode: 'dedicated-wan' });
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const containerEl = new MockContainerEl('div');
        tab.containerEl = containerEl as never;
        tab.display();
        openSettingsPage(containerEl, 'image-defaults');

        const apiTokenButton = getMockSettingRecords()
            .find((record) => record.name === pluginT('plugin.settings.imageGeneration.token.name'))
            ?.buttons[0];
        expect(apiTokenButton?.text).toBe(pluginT('plugin.settings.legal.open'));
        expect(apiTokenButton?.onClick).toBeDefined();
        expect(plugin.getConfiguredImageAPITokenSecret).not.toHaveBeenCalled();

        await apiTokenButton!.onClick!();
        await apiTokenButton!.onClick!();

        expect(plugin.getConfiguredImageAPITokenSecret).toHaveBeenCalledTimes(1);
        expect(getMockModalInstances()).toHaveLength(1);
        const modalSecretInput = getMockSettingRecords()
            .flatMap((record) => record.texts)
            .find((text) => text.placeholder === 'sk-...');
        expect(modalSecretInput?.inputEl?.type).toBe('password');
        expect(modalSecretInput?.inputEl?.autocomplete).toBe('off');
        expect(modalSecretInput?.inputEl?.autocapitalize).toBe('none');
        expect(modalSecretInput?.inputEl?.spellcheck).toBe(false);
        expect(modalSecretInput?.inputEl?.setAttribute).toHaveBeenCalledWith('autocorrect', 'off');
        expect(modalSecretInput?.inputEl?.focus).not.toHaveBeenCalled();
        expect(modalSecretInput?.inputEl?.select).not.toHaveBeenCalled();
        expect(plugin.setImageAPITokenSecret).not.toHaveBeenCalled();

        getMockModalInstances()[0].close();
        await apiTokenButton!.onClick!();
        expect(getMockModalInstances()).toHaveLength(2);
    });

    it('fails closed with visible feedback when an explicit token read throws', async () => {
        const { Notice } = jest.requireMock('obsidian') as { Notice: jest.Mock };
        const plugin = makePlugin({ imageGenerationConnectionMode: 'dedicated-wan' });
        plugin.getConfiguredImageAPITokenSecret.mockImplementation(() => {
            throw new Error('keychain unavailable');
        });
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const containerEl = new MockContainerEl('div');
        tab.containerEl = containerEl as never;
        tab.display();
        openSettingsPage(containerEl, 'image-defaults');
        const apiTokenButton = getMockSettingRecords()
            .find((record) => record.name === pluginT('plugin.settings.imageGeneration.token.name'))
            ?.buttons[0];

        await apiTokenButton?.onClick?.();

        expect(plugin.clearTokenCache).toHaveBeenCalledTimes(1);
        expect(plugin.log).toHaveBeenCalledWith('Failed to read API token');
        expect(Notice).toHaveBeenCalledWith('Could not open the API token. Try again.', 4000);
        expect(getMockModalInstances()).toHaveLength(0);
    });

    it('keeps an existing API token when removal confirmation is canceled', async () => {
        setMockConfirmDecision(false);
        const plugin = makePlugin({ imageGenerationConnectionMode: 'dedicated-wan' });
        plugin.getConfiguredImageAPITokenSecret.mockReturnValue('sk-existing-token');
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const containerEl = new MockContainerEl('div');
        tab.containerEl = containerEl as never;
        tab.display();
        openSettingsPage(containerEl, 'image-defaults');

        const apiTokenButton = getMockSettingRecords()
            .find((record) => record.name === pluginT('plugin.settings.imageGeneration.token.name'))
            ?.buttons[0];
        expect(apiTokenButton?.text).toBe(pluginT('plugin.settings.legal.open'));
        await apiTokenButton!.onClick!();

        const modalSecretInput = getMockSettingRecords()
            .flatMap((record) => record.texts)
            .find((text) => text.placeholder === 'sk-...');
        expect(modalSecretInput?.value).toBe('sk-existing-token');
        modalSecretInput!.onChange!('');
        const saveButton = [...getMockSettingRecords()]
            .reverse()
            .flatMap((record) => record.buttons)
            .find((button) => button.text === 'Save');
        await saveButton!.onClick!();

        expect(confirmUserAction).toHaveBeenCalledTimes(1);
        expect(plugin.setImageAPITokenSecret).not.toHaveBeenCalled();
        expect(plugin.notifyAIReadinessChanged).not.toHaveBeenCalled();
        expect(saveButton?.disabled).toBe(false);
    });

    it('clears an existing API token only after confirmation', async () => {
        setMockConfirmDecision(true);
        const plugin = makePlugin({ imageGenerationConnectionMode: 'dedicated-wan' });
        plugin.getConfiguredImageAPITokenSecret.mockReturnValue('sk-existing-token');
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const containerEl = new MockContainerEl('div');
        tab.containerEl = containerEl as never;
        tab.display();
        openSettingsPage(containerEl, 'image-defaults');

        const apiTokenButton = getMockSettingRecords()
            .find((record) => record.name === pluginT('plugin.settings.imageGeneration.token.name'))
            ?.buttons[0];
        await apiTokenButton!.onClick!();
        const modalSecretInput = getMockSettingRecords()
            .flatMap((record) => record.texts)
            .find((text) => text.placeholder === 'sk-...');
        modalSecretInput!.onChange!('');
        const saveButton = [...getMockSettingRecords()]
            .reverse()
            .flatMap((record) => record.buttons)
            .find((button) => button.text === 'Save');

        await saveButton!.onClick!();
        await saveButton!.onClick!();

        expect(plugin.setImageAPITokenSecret).toHaveBeenCalledWith('');
        expect(plugin.setImageAPITokenSecret).toHaveBeenCalledTimes(1);
        expect(plugin.notifyAIReadinessChanged).toHaveBeenCalledTimes(1);
        expect(plugin.setImageAPITokenSecret.mock.invocationCallOrder[0])
            .toBeLessThan(plugin.notifyAIReadinessChanged.mock.invocationCallOrder[0]);
    });

    it('saves once and refreshes the token button through the real click entrypoint', async () => {
        let storedToken: string | null = null;
        const plugin = makePlugin({ imageGenerationConnectionMode: 'dedicated-wan' });
        const app = makeMockApp();
        plugin.getConfiguredImageAPITokenSecret.mockImplementation(() => storedToken);
        plugin.setImageAPITokenSecret.mockImplementation(async (value: string) => {
            const token = String(value);
            storedToken = token === '' ? null : token;
        });
        const tab = new SettingTab(app as never, plugin as never);
        const containerEl = new MockContainerEl('div');
        tab.containerEl = containerEl as never;
        tab.display();
        openSettingsPage(containerEl, 'image-defaults');

        const apiTokenButton = getMockSettingRecords()
            .find((record) => record.name === pluginT('plugin.settings.imageGeneration.token.name'))
            ?.buttons[0];
        expect(apiTokenButton?.text).toBe(pluginT('plugin.settings.legal.open'));
        await apiTokenButton!.onClick!();
        const modalSecretInput = getMockSettingRecords()
            .flatMap((record) => record.texts)
            .find((text) => text.placeholder === 'sk-...');
        expect(modalSecretInput?.onChange).toBeDefined();
        modalSecretInput!.onChange!('sk-modal-token');

        const saveButton = [...getMockSettingRecords()]
            .reverse()
            .flatMap((record) => record.buttons)
            .find((button) => button.text === 'Save');
        expect(saveButton?.onClick).toBeDefined();
        await saveButton!.onClick!();
        await saveButton!.onClick!();

        expect(plugin.setImageAPITokenSecret).toHaveBeenCalledWith('sk-modal-token');
        expect(plugin.setImageAPITokenSecret).toHaveBeenCalledTimes(1);
        expect(plugin.setAPITokenSecret).not.toHaveBeenCalled();
        expect(plugin.getConfiguredAPITokenSecret).not.toHaveBeenCalled();
        expect(plugin.notifyAIReadinessChanged).toHaveBeenCalledTimes(1);
        const latestApiTokenRecord = [...getMockSettingRecords()]
            .reverse()
            .find((record) => record.name === pluginT('plugin.settings.imageGeneration.token.name'));
        expect(latestApiTokenRecord?.buttons[0]).not.toBe(apiTokenButton);
        await latestApiTokenRecord!.buttons[0].onClick!();
        const reopened = getMockSettingRecords().flatMap(record => record.texts)
            .filter(text => text.placeholder === 'sk-...').at(-1);
        expect(reopened?.value).toBe('sk-modal-token');
    });

    it('closes the token modal and releases its guard when Settings hides', async () => {
        const plugin = makePlugin({ imageGenerationConnectionMode: 'dedicated-wan' });
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const containerEl = new MockContainerEl('div');
        Object.assign(containerEl, {
            ownerDocument: {
                body: {
                    classList: {
                        add: jest.fn(),
                        remove: jest.fn(),
                        contains: jest.fn(() => false),
                    },
                },
            },
        });
        tab.containerEl = containerEl as never;
        tab.display();
        openSettingsPage(containerEl, 'image-defaults');

        const apiTokenButton = getMockSettingRecords()
            .find((record) => record.name === pluginT('plugin.settings.imageGeneration.token.name'))
            ?.buttons[0];
        await apiTokenButton!.onClick!();
        expect(getMockModalInstances()).toHaveLength(1);

        tab.hide();
        expect(getMockModalInstances()[0].closed).toBe(true);
        tab.display();
        openSettingsPage(containerEl, 'image-defaults');
        const reopened = getMockSettingRecords().filter(row => row.name === pluginT('plugin.settings.imageGeneration.token.name')).at(-1)!;
        await reopened.buttons[0].onClick!();

        expect(getMockModalInstances()).toHaveLength(2);
    });

    it('does not remove a token if Settings closes during confirmation and modal close throws', async () => {
        let resolveRemoval: ((confirmed: boolean) => void) | undefined;
        (confirmUserAction as jest.Mock).mockImplementationOnce(() => new Promise<boolean>((resolve) => {
            resolveRemoval = resolve;
        }));
        const plugin = makePlugin({ imageGenerationConnectionMode: 'dedicated-wan' });
        plugin.getConfiguredImageAPITokenSecret.mockReturnValue('sk-existing-token');
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const containerEl = new MockContainerEl('div');
        Object.assign(containerEl, {
            ownerDocument: {
                body: {
                    classList: {
                        add: jest.fn(),
                        remove: jest.fn(),
                        contains: jest.fn(() => false),
                    },
                },
            },
        });
        tab.containerEl = containerEl as never;
        tab.display();
        openSettingsPage(containerEl, 'image-defaults');

        const apiTokenButton = getMockSettingRecords()
            .find((record) => record.name === pluginT('plugin.settings.imageGeneration.token.name'))
            ?.buttons[0];
        await apiTokenButton!.onClick!();
        const modalSecretInput = getMockSettingRecords()
            .flatMap((record) => record.texts)
            .find((text) => text.placeholder === 'sk-...');
        modalSecretInput!.onChange!('');
        const saveButton = [...getMockSettingRecords()]
            .reverse()
            .flatMap((record) => record.buttons)
            .find((button) => button.text === 'Save');

        const pendingSave = saveButton!.onClick!() as Promise<unknown>;
        await Promise.resolve();
        (globalThis as typeof globalThis & { __paModalCloseError?: unknown }).__paModalCloseError =
            new Error('close failed');
        tab.hide();
        resolveRemoval!(true);
        await pendingSave;

        expect(plugin.setImageAPITokenSecret).not.toHaveBeenCalled();
        expect(getMockModalInstances()[0].closed).toBe(false);
        expect(getMockModalInstances()[0].modalEl.remove).toHaveBeenCalledTimes(1);
        expect(getMockModalInstances()[0].containerEl.remove).toHaveBeenCalledTimes(1);
        expect(plugin.log).toHaveBeenCalledWith('Failed to close API token editor');
    });

    it('keeps the token modal retryable after a safe storage-write failure', async () => {
        const { Notice } = jest.requireMock('obsidian') as { Notice: jest.Mock };
        Notice.mockClear();
        const plugin = makePlugin({ imageGenerationConnectionMode: 'dedicated-wan' });
        plugin.setImageAPITokenSecret.mockRejectedValueOnce(new Error('write failed'));
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const containerEl = new MockContainerEl('div');
        tab.containerEl = containerEl as never;
        tab.display();
        openSettingsPage(containerEl, 'image-defaults');

        const apiTokenButton = getMockSettingRecords()
            .find((record) => record.name === pluginT('plugin.settings.imageGeneration.token.name'))
            ?.buttons[0];
        await apiTokenButton!.onClick!();
        const modalSecretInput = getMockSettingRecords()
            .flatMap((record) => record.texts)
            .find((text) => text.placeholder === 'sk-...');
        modalSecretInput!.onChange!('sk-sensitive-token');
        const saveButton = [...getMockSettingRecords()]
            .reverse()
            .flatMap((record) => record.buttons)
            .find((button) => button.text === 'Save');

        await saveButton!.onClick!();

        expect(saveButton?.disabled).toBe(false);
        expect(plugin.log).toHaveBeenCalledWith('Failed to save API token');
        expect(JSON.stringify(plugin.log.mock.calls)).not.toContain('sk-sensitive-token');
        expect(Notice).toHaveBeenCalledWith('Could not save the API token. Try again.', 4000);
        expect(Notice).not.toHaveBeenCalledWith('API token saved.', 3000);
        expect(plugin.notifyAIReadinessChanged).toHaveBeenCalledTimes(1);
        expect(plugin.setImageAPITokenSecret.mock.invocationCallOrder[0])
            .toBeLessThan(plugin.notifyAIReadinessChanged.mock.invocationCallOrder[0]);
        const failedStateTokenRecord = [...getMockSettingRecords()]
            .reverse()
            .find((record) => record.name === pluginT('plugin.settings.imageGeneration.token.name'));
        expect(failedStateTokenRecord!.buttons[0].text).toBe(pluginT('plugin.settings.legal.open'));
        expect(failedStateTokenRecord!.buttons[0]).not.toBe(apiTokenButton);

        await saveButton!.onClick!();
        expect(plugin.setImageAPITokenSecret).toHaveBeenCalledTimes(2);
        expect(plugin.notifyAIReadinessChanged).toHaveBeenCalledTimes(2);
    });

    it('reports a saved token even if refreshing the Settings row fails', async () => {
        const { Notice } = jest.requireMock('obsidian') as { Notice: jest.Mock };
        Notice.mockClear();
        const plugin = makePlugin({ imageGenerationConnectionMode: 'dedicated-wan' });
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const containerEl = new MockContainerEl('div');
        tab.containerEl = containerEl as never;
        tab.display();
        openSettingsPage(containerEl, 'image-defaults');

        const apiTokenButton = getMockSettingRecords()
            .find((record) => record.name === pluginT('plugin.settings.imageGeneration.token.name'))
            ?.buttons[0];
        await apiTokenButton!.onClick!();
        const modalSecretInput = getMockSettingRecords()
            .flatMap((record) => record.texts)
            .find((text) => text.placeholder === 'sk-...');
        modalSecretInput!.onChange!('sk-sensitive-token');
        const saveButton = [...getMockSettingRecords()]
            .reverse()
            .flatMap((record) => record.buttons)
            .find((button) => button.text === 'Save');
        jest.spyOn(
            tab as unknown as { rebuildFeaturedImage(): void },
            'rebuildFeaturedImage',
        ).mockImplementationOnce(() => {
            throw new Error('refresh failed');
        });

        await saveButton!.onClick!();

        expect(plugin.setImageAPITokenSecret).toHaveBeenCalledWith('sk-sensitive-token');
        expect(plugin.log).toHaveBeenCalledWith('Failed to refresh API token setting');
        expect(JSON.stringify(plugin.log.mock.calls)).not.toContain('sk-sensitive-token');
        expect(Notice).toHaveBeenCalledWith('API token saved.', 3000);
        expect(Notice).not.toHaveBeenCalledWith('Could not save the API token. Try again.', 4000);
        expect(getMockModalInstances()[0].closed).toBe(true);
    });

    it('cleans up a partially opened token modal and allows retry', async () => {
        const plugin = makePlugin({ imageGenerationConnectionMode: 'dedicated-wan' });
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const containerEl = new MockContainerEl('div');
        tab.containerEl = containerEl as never;
        tab.display();
        openSettingsPage(containerEl, 'image-defaults');
        const apiTokenButton = getMockSettingRecords()
            .find((record) => record.name === pluginT('plugin.settings.imageGeneration.token.name'))
            ?.buttons[0];
        (globalThis as typeof globalThis & { __paModalOpenError?: unknown }).__paModalOpenError =
            new Error('open failed');

        await apiTokenButton!.onClick!();

        expect(getMockModalInstances()).toHaveLength(1);
        expect(getMockModalInstances()[0].closed).toBe(true);
        expect(plugin.log).toHaveBeenCalledWith('Failed to open API token editor');

        delete (globalThis as typeof globalThis & { __paModalOpenError?: unknown }).__paModalOpenError;
        await apiTokenButton!.onClick!();
        expect(getMockModalInstances()).toHaveLength(2);
    });
});

describe('Phase 4 P1 UX', () => {
    it.each([
        ['Excluded folders', 'folders'], ['Excluded tags', 'tags'],
        ['Memory Exclude Path', 'memory'],
    ] as const)('retains the %s draft across failed persistence and reopening while the previous scope remains active', async (name, key) => {
        const plugin = makePlugin({
            dataBoundary: { ...DEFAULT_SETTINGS.dataBoundary, excludedFolders: ['private'], excludedTags: ['private'] },
            vssCacheExcludePath: ['private'] });
        const read = {
            folders: () => plugin.settings.dataBoundary.excludedFolders,
            tags: () => plugin.settings.dataBoundary.excludedTags,
            memory: () => plugin.settings.vssCacheExcludePath,
        };
        let rejectSave!: (reason: unknown) => void;
        plugin.saveSettings.mockImplementationOnce(() => new Promise<void>((_resolve, reject) => { rejectSave = reject; }));
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const container = new MockContainerEl('div');
        tab.containerEl = container as never;
        tab.display();
        const currentRow = () => [...getMockSettingRecords()].reverse().find((row) => row.name === name
            && (key === 'folders' ? row.desc === pluginT('plugin.settings.dataBoundary.excludedFolders.desc')
                : key === 'tags' ? row.desc === pluginT('plugin.settings.dataBoundary.excludedTags.desc') : true))!;
        currentRow().texts[0].onChange!('');
        expect(read[key]()).toEqual(['private']);
        expect(plugin.saveSettingsPermissions).not.toHaveBeenCalled();
        sourceScopeButton(currentRow()).dispatchEvent('click');
        expect(read[key]()).toEqual(['private']);
        expect(plugin.saveSettingsPermissions).toHaveBeenCalledTimes(1);
        tab.hide();
        tab.display();
        const reopened = currentRow();
        expect(reopened.texts[0].value).toBe('');
        expect(sourceScopeButton(reopened).disabled).toBe(true);
        rejectSave(new Error('disk unavailable'));
        await settleSettingsCallbacks();
        expect(read[key]()).toEqual(['private']);
        expect(reopened.texts[0].value).toBe('');
        expect(sourceScopeButton(reopened).disabled).toBe(false);
        expect(sourceScopeButton(reopened).textContent).toBe(pluginT('plugin.settings.sourceScope.retry'));
        sourceScopeButton(reopened).dispatchEvent('click');
        await settleSettingsCallbacks();
        expect(read[key]()).toEqual([]);
        for (const sibling of Object.keys(read) as Array<keyof typeof read>) {
            if (sibling !== key) expect(read[sibling]()).toEqual(['private']);
        }
        expect(plugin.saveSettingsPermissions).toHaveBeenCalledTimes(2);
        expect(plugin.cancelActiveMemoryPreparation).not.toHaveBeenCalled();
    });

    it.each([true, false])('keeps a pending toggle disabled after reopening and synchronizes the current control on success=%p', async (succeeds) => {
        (globalThis as typeof globalThis & { __paToggleSetValueEmitsChange?: boolean }).__paToggleSetValueEmitsChange = true;
        const plugin = makePlugin({ retrievalHabitProfile: { enabled: false, state: { aggregates: [] } } });
        setMockConfirmDecision(true);
        let resolveSave!: () => void;
        let rejectSave!: (reason: unknown) => void;
        plugin.saveSettings.mockImplementationOnce(() => new Promise<void>((resolve, reject) => {
            resolveSave = resolve;
            rejectSave = reject;
        }));
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const container = new MockContainerEl('div');
        tab.containerEl = container as never;
        const control = () => {
            const row = [...getMockSettingRecords()].reverse().find((candidate) => candidate.name ===
                pluginT('plugin.settings.retrievalHabit.enabled.name'))!;
            return row.toggles[0];
        };
        tab.display();
        const original = control();
        const saving = original.onChange!(true);
        for (let index = 0; index < 4; index += 1) await Promise.resolve();
        expect(plugin.saveSettingsPermissions).toHaveBeenCalledTimes(1);
        tab.hide();
        tab.display();
        const reopened = control();
        expect(reopened).not.toBe(original);
        expect(reopened).toMatchObject({ value: false, disabled: true });
        if (succeeds) resolveSave();
        else rejectSave(new Error('disk unavailable'));
        await saving;
        expect(reopened).toMatchObject({
            value: succeeds, disabled: false,
        });
        expect(plugin.saveSettingsPermissions).toHaveBeenCalledTimes(1);
    });

    it('does not submit an opt-in after Settings closes while confirmation is pending', async () => {
        const plugin = makePlugin({ retrievalHabitProfile: { enabled: false, state: { aggregates: [] } } });
        let resolveConfirmation!: (value: boolean) => void;
        (confirmUserAction as jest.Mock).mockImplementationOnce(() => new Promise<boolean>((resolve) => { resolveConfirmation = resolve; }));
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        tab.containerEl = new MockContainerEl('div') as never;
        tab.display();
        const row = getMockSettingRecords().find((candidate) => candidate.name === pluginT('plugin.settings.retrievalHabit.enabled.name'))!;
        const pending = row.toggles[0].onChange!(true);
        tab.hide();
        tab.display();
        resolveConfirmation(true);
        await pending;
        expect(plugin.saveSettingsPermissions).not.toHaveBeenCalled();
        expect(plugin.settings.retrievalHabitProfile.enabled).toBe(false);
        const reopened = [...getMockSettingRecords()].reverse()
            .find((candidate) => candidate.name === pluginT('plugin.settings.retrievalHabit.enabled.name'))!.toggles[0];
        expect(reopened).toMatchObject({ value: false, disabled: false });
    });

    it('keeps learning and recall opt-ins independently available while note Memory is off, without authorizing pending or failed saves', async () => {
        (globalThis as typeof globalThis & { __paToggleSetValueEmitsChange?: boolean }).__paToggleSetValueEmitsChange = true;
        const plugin = makePlugin({ memoryEnabled: false, memoryExtractionEnabled: false,
            retrievalHabitProfile: { enabled: false, state: { aggregates: [] } } });
        setMockConfirmDecision(true);
        let rejectSave!: (reason: unknown) => void;
        plugin.saveSettings.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectSave = reject; }));
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const container = new MockContainerEl('div');
        tab.containerEl = container as never;
        tab.display();
        const extraction = getMockSettingRecords().find((row) => row.name === pluginT('plugin.memoryExtraction.settings.enabled.name'))!.toggles[0];
        const recall = getMockSettingRecords().find((row) => row.name === pluginT('plugin.settings.retrievalHabit.enabled.name'))!.toggles[0];
        const memory = openSettingsPage(container, 'memory');
        const memoryStatus = () => memory.querySelector('.pa-settings-memory-preference-status')?.textContent;
        expect(extraction.disabled).toBe(false);
        expect(recall.disabled).toBe(false);
        expect(memoryStatus()).toBe(pluginT('plugin.settings.memory.status.off'));
        const saving = extraction.onChange!(true);
        for (let index = 0; index < 4; index += 1) await Promise.resolve();
        expect(plugin.saveSettingsPermissions).toHaveBeenCalledTimes(1);
        expect(extraction).toMatchObject({ value: false, disabled: true });
        expect(plugin.settings.memoryExtractionEnabled).toBe(false);
        expect(plugin.settings.memoryExtractionConsent.state).toBe('unconfirmed');
        expect(plugin.settings.retrievalHabitProfile.enabled).toBe(false);
        await extraction.onChange!(true);
        expect(plugin.saveSettingsPermissions).toHaveBeenCalledTimes(1);
        rejectSave(new Error('disk unavailable'));
        await saving;
        expect(extraction).toMatchObject({ value: false, disabled: false });
        expect(plugin.settings.memoryExtractionEnabled).toBe(false);
        await extraction.onChange!(true);
        expect(plugin.saveSettingsPermissions).toHaveBeenCalledTimes(2);
        expect(plugin.settings.memoryExtractionEnabled).toBe(true);
        expect(plugin.settings.memoryExtractionConsent.state).toBe('confirmed');
        expect(plugin.settings.memoryEnabled).toBe(false);
        expect(plugin.settings.retrievalHabitProfile.enabled).toBe(false);
        const currentRecall = [...getMockSettingRecords()].reverse()
            .find((row) => row.name === pluginT('plugin.settings.retrievalHabit.enabled.name'))!.toggles[0];
        await currentRecall.onChange!(true);
        expect(plugin.settings.retrievalHabitProfile.enabled).toBe(true);
        expect(plugin.settings.memoryEnabled).toBe(false);
        expect(plugin.saveSettingsPermissions).toHaveBeenCalledTimes(3);
        expect(memoryStatus()).toBe(pluginT('plugin.settings.memory.status.pausedLearning'));
        expect(mockDomTextContent(settingsNav(container, 'memory'))).toContain(pluginT('plugin.settings.home.memory.learningPaused'));
    });

    it('keeps generated-note edits local until an explicit save and allows retry after failure', async () => {
        const plugin = makePlugin();
        let rejectSave!: (reason: unknown) => void;
        plugin.saveSettings.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectSave = reject; }));
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        tab.containerEl = new MockContainerEl('div') as never;
        tab.display();
        const row = getMockSettingRecords().find((record) => record.name === 'Generated notes')!;
        const dropdown = row.dropdowns[0];
        void dropdown.onChange!('include-generated');
        expect(plugin.saveSettingsPermissions).not.toHaveBeenCalled();
        expect(plugin.settings.dataBoundary.generatedNotePolicy).toBe('exclude-generated');

        sourceScopeButton(row).dispatchEvent('click');
        for (let index = 0; index < 4; index += 1) await Promise.resolve();
        expect(plugin.saveSettingsPermissions).toHaveBeenCalledTimes(1);
        expect(plugin.settings.dataBoundary.generatedNotePolicy).toBe('exclude-generated');

        tab.hide();
        tab.display();
        const reopenedRow = [...getMockSettingRecords()].reverse()
            .find((record) => record.name === 'Generated notes')!;
        const reopened = reopenedRow.dropdowns[0];
        expect(reopened).toMatchObject({ value: 'include-generated', disabled: true });
        rejectSave(new Error('disk unavailable'));
        await settleSettingsCallbacks();
        expect(plugin.settings.dataBoundary.generatedNotePolicy).toBe('exclude-generated');
        expect(reopened).toMatchObject({ value: 'include-generated', disabled: false });
        expect(sourceScopeButton(reopenedRow).disabled).toBe(false);
        expect(sourceScopeButton(reopenedRow).textContent).toBe(pluginT('plugin.settings.sourceScope.retry'));

        sourceScopeButton(reopenedRow).dispatchEvent('click');
        await settleSettingsCallbacks();
        expect(plugin.settings.dataBoundary.generatedNotePolicy).toBe('include-generated');
        expect(plugin.saveSettingsPermissions).toHaveBeenCalledTimes(2);
        expect(plugin.settings.dataBoundary.excludedFolders).toEqual(DEFAULT_SETTINGS.dataBoundary.excludedFolders);
    });

    it('retains ordinary edits with visible failed-save feedback and retries locally', async () => {
        const plugin = makePlugin();
        plugin.saveSettings.mockRejectedValueOnce(new Error('disk unavailable'));
        const tab = new SettingTab(makeMockApp() as never, plugin as never);
        const container = new MockContainerEl('div');
        tab.containerEl = container as never;
        tab.display();
        const display = jest.spyOn(tab, 'display');
        const author = getMockSettingRecords().find((row) => row.name === 'Author')!.texts[0];
        const debounce = (tab as unknown as {
            debouncedSaveRunner: { run(): void; __record: MockDebounceRecord };
        }).debouncedSaveRunner;
        const queued = debounce.__record.calls.length;
        author.onChange!('Draft author');
        expect(plugin.settings.author).toBe('Draft author');
        expect(debounce.__record.calls).toHaveLength(queued + 1);
        expect(plugin.saveSettings).not.toHaveBeenCalled();
        const feedback = container.findAll('.pa-settings-save-feedback')[0];
        expect(feedback.hidden).toBe(false);
        expect(feedback.findAll('span')[0]?.textContent).toBe(pluginT('plugin.settings.simple.saving'));
        debounce.run();
        await Promise.resolve();
        await Promise.resolve();
        expect(feedback.findAll('span')[0]?.textContent).toBe(pluginT('plugin.settings.simple.saveFailed'));
        expect(author.value).toBe('Draft author');
        expect(display).not.toHaveBeenCalled();
        feedback.findAll('button')[0].dispatchEvent('click');
        await Promise.resolve();
        await Promise.resolve();
        expect(plugin.saveSettings).toHaveBeenCalledTimes(2);
        expect(feedback.hidden).toBe(true);
        expect(display).not.toHaveBeenCalled();
    });

    type Phase4Internals = {
        debouncedSaveRunner: { __record: MockDebounceRecord };
        rebuildMemorySubSettings: () => void;
        memorySubContainer: { children: unknown[] } | null;
    };

    describe('4a: text input debounce', () => {
        it('hide() cancels a pending debounce and flushes the changed setting once', async () => {
            const plugin = makePlugin();
            const tab = new SettingTab(makeMockApp() as never, plugin as never);
            tab.containerEl = new MockContainerEl('div') as never;
            tab.display();

            const targetPath = getMockSettingRecords().find((record) => record.name === 'Target Path')?.texts[0];
            await targetPath?.onChange?.('notes');
            const debounceRecord = (tab as unknown as Phase4Internals).debouncedSaveRunner.__record;
            const beforeCancels = debounceRecord.cancelled;
            const beforeSaves = plugin.saveSettings.mock.calls.length;

            tab.hide();

            expect(debounceRecord.cancelled).toBe(beforeCancels + 1);
            expect(plugin.saveSettings.mock.calls.length).toBe(beforeSaves + 1);
        });

        it('opening and closing Settings without an edit performs no persistent save', () => {
            const plugin = makePlugin();
            const tab = new SettingTab(makeMockApp() as never, plugin as never);
            tab.containerEl = new MockContainerEl('div') as never;
            tab.display();

            tab.hide();

            expect(plugin.saveSettings).not.toHaveBeenCalled();
        });
    });

    describe('4b: Memory sub-settings hide when memory is off', () => {
        it('does not expose the legacy automatic-Memory toggle in effect-based mode', () => {
            const plugin = makePlugin({ confirmedMemoryCount: 30, memoryAutoAcceptPaused: false });
            plugin.getMemoryGovernanceUiMode.mockReturnValue('effect_based');
            const tab = new SettingTab(makeMockApp() as never, plugin as never);
            tab.containerEl = new MockContainerEl('div') as never;

            tab.display();

            expect(getMockSettingRecords().map((record) => record.name))
                .not.toContain('Remember trusted suggestions automatically');
        });

        it('rolls back the Level 2 automatic Memory toggle when persistence fails, then persists a retry', async () => {
            const plugin = makePlugin({ confirmedMemoryCount: 30, memoryAutoAcceptPaused: false });
            plugin.getMemoryGovernanceUiMode.mockReturnValue('legacy_threshold');
            plugin.setMemoryAutoAcceptPaused.mockRejectedValueOnce(new Error('disk unavailable'));
            const tab = new SettingTab(makeMockApp() as never, plugin as never);
            tab.containerEl = new MockContainerEl('div') as never;
            tab.display();

            const record = getMockSettingRecords()
                .find((candidate) => candidate.name === 'Remember trusted suggestions automatically');
            const toggle = record?.toggles[0];
            expect(toggle).toMatchObject({ value: true });

            await toggle?.onChange?.(false);

            expect(plugin.settings.memoryAutoAcceptPaused).toBe(false);
            expect(toggle?.value).toBe(true);
            expect(plugin.log).toHaveBeenCalledWith(
                'Failed to save Settings permission',
                expect.any(Error),
            );
            const { Notice } = jest.requireMock('obsidian') as { Notice: jest.Mock };
            expect(Notice).toHaveBeenCalledWith(
                pluginT('plugin.settings.simple.permissionSaveFailed'),
                5000,
            );

            let persistedPaused = false;
            plugin.setMemoryAutoAcceptPaused.mockImplementation(async (paused: boolean) => {
                plugin.settings.memoryAutoAcceptPaused = paused;
                persistedPaused = paused;
            });
            await toggle?.onChange?.(false);

            expect(plugin.settings.memoryAutoAcceptPaused).toBe(true);
            expect(persistedPaused).toBe(true);
            expect(mergeLoadedSettings({ memoryAutoAcceptPaused: persistedPaused }).memoryAutoAcceptPaused).toBe(true);
        });

        it('defaults learning on without enabling Vault Insights or inventing confirmation', () => {
            expect(DEFAULT_SETTINGS.memoryExtractionEnabled).toBe(true);
            expect(DEFAULT_SETTINGS.memoryExtractionIncludeVaultInsights).toBe(false);
            expect(DEFAULT_SETTINGS.memoryExtractionConsent.state).toBe("unconfirmed");
            const plugin = makePlugin();
            const tab = new SettingTab(makeMockApp() as never, plugin as never);
            tab.containerEl = new MockContainerEl('div') as never;
            tab.display();

            const records = getMockSettingRecords();
            expect(records.find((r) => r.name === pluginT('plugin.memoryExtraction.settings.enabled.name'))?.toggles[0])
                .toMatchObject({ value: true });
            expect(records.find((r) => r.name === pluginT('plugin.memoryExtraction.settings.includeVaultInsights.name'))?.toggles[0])
                .toMatchObject({ value: false });
        });

        it('persists an independently confirmed Vault Insights opt-in from default learning', async () => {
            const plugin = makePlugin();
            const tab = new SettingTab(makeMockApp() as never, plugin as never);
            tab.containerEl = new MockContainerEl('div') as never;
            tab.display();
            const toggle = getMockSettingRecords().find((r) => r.name === pluginT('plugin.memoryExtraction.settings.includeVaultInsights.name'))!.toggles[0];
            setMockConfirmDecision(false);
            await toggle.onChange!(true);
            expect(plugin.settings.memoryExtractionIncludeVaultInsights).toBe(false);
            expect(plugin.settings.memoryExtractionConsent.confirmedAt).toBeUndefined();
            setMockConfirmDecision(true);
            await toggle.onChange!(true);
            expect(plugin.settings.memoryExtractionConsent).toMatchObject({ state: 'confirmed', confirmedAt: expect.any(String) });
            const reloaded = mergeLoadedSettings(plugin.settings);
            expect(reloaded.memoryExtractionIncludeVaultInsights).toBe(true);
            expect(reloaded.learningPreferences?.memoryExtraction).toBe('default');
            expect(reloaded.retrievalHabitProfile.enabled).toBe(true);
        });

        it('shows AI Insights entry point without enabling Advanced memory controls', () => {
            const plugin = makePlugin({
                showAdvancedMemoryControls: false,
                memoryExtractionEnabled: true,
                memoryExtractionConsent: {
                    state: "confirmed",
                    version: 1,
                    confirmedAt: "2026-06-29T12:00:00.000Z",
                },
            });
            const tab = new SettingTab(makeMockApp() as never, plugin as never);
            tab.containerEl = new MockContainerEl('div') as never;
            tab.display();

            const record = getMockSettingRecords().find((r) => r.name === 'AI Insights');
            expect(record?.buttons[0]).toMatchObject({
                text: 'View AI Insights',
                disabled: false,
            });

            record?.buttons[0]?.onClick?.();
            expect(plugin.showAiInsights).toHaveBeenCalledTimes(1);
        });

        it('re-checks the AI Insights gate before opening from Settings', () => {
            const plugin = makePlugin({
                showAdvancedMemoryControls: false,
                memoryExtractionEnabled: true,
                memoryExtractionConsent: {
                    state: "confirmed",
                    version: 1,
                    confirmedAt: "2026-06-29T12:00:00.000Z",
                },
            });
            (plugin.canShowAiInsights as jest.Mock)
                .mockReturnValueOnce(true)
                .mockReturnValueOnce(false);
            const tab = new SettingTab(makeMockApp() as never, plugin as never);
            tab.containerEl = new MockContainerEl('div') as never;
            tab.display();

            const record = getMockSettingRecords().find((r) => r.name === 'AI Insights');
            expect(record?.buttons[0]).toMatchObject({
                text: 'View AI Insights',
                disabled: false,
            });

            record?.buttons[0]?.onClick?.();
            expect(plugin.showAiInsights).not.toHaveBeenCalled();
        });

        it('requires explicit confirmation before enabling AI Memory Extraction', async () => {
            (confirmUserAction as jest.Mock).mockClear();
            const plugin = makePlugin({ memoryExtractionEnabled: false });
            const tab = new SettingTab(makeMockApp() as never, plugin as never);
            tab.containerEl = new MockContainerEl('div') as never;
            tab.display();

            const toggle = getMockSettingRecords()
                .find((r) => r.name === pluginT('plugin.memoryExtraction.settings.enabled.name'))?.toggles[0];
            expect(toggle?.onChange).toBeDefined();

            setMockConfirmDecision(false);
            await toggle!.onChange!(true);
            expect(confirmUserAction).toHaveBeenCalledTimes(1);
            expect(plugin.settings.memoryExtractionEnabled).toBe(false);
            expect(toggle!.value).toBe(false);
            expect(plugin.saveSettings).not.toHaveBeenCalled();

            (confirmUserAction as jest.Mock).mockClear();
            setMockConfirmDecision(true);
            await toggle!.onChange!(true);

            expect(plugin.settings.memoryExtractionEnabled).toBe(true);
            expect(plugin.settings.memoryExtractionConsent).toMatchObject({
                state: "confirmed",
                version: 1,
                confirmedAt: expect.any(String),
            });
            expect(plugin.saveSettings).toHaveBeenCalledTimes(1);
            const options = (confirmUserAction as jest.Mock).mock.calls[0]?.[1] as { message?: string };
            expect(options?.message).toContain('Conversation content');
            expect(options?.message).toContain('configured AI provider');
            expect(options?.message).toContain('AI credits or API calls');
            expect(options?.message).toContain('stored locally');
            expect(options?.message).toContain('future AI context');
            expect(getMockSettingRecords().map((r) => r.name)).toContain(pluginT('plugin.memoryExtraction.settings.includeVaultInsights.name'));
        });

        it.each(['save', 'confirmation'])('does not re-enable Vault Insights when learning is disabled during a pending %s', async pending => {
            const plugin = makePlugin({ memoryExtractionEnabled: true, memoryExtractionIncludeVaultInsights: false });
            const tab = new SettingTab(makeMockApp() as never, plugin as never);
            tab.containerEl = new MockContainerEl('div') as never;
            tab.display();
            const toggle = (name: string) => getMockSettingRecords().find(row => row.name === name)!.toggles[0];
            const learning = toggle(pluginT('plugin.memoryExtraction.settings.enabled.name'));
            const sharing = toggle(pluginT('plugin.memoryExtraction.settings.includeVaultInsights.name'));
            if (pending === 'save') {
                setMockConfirmDecision(true);
                let release!: () => void;
                plugin.saveSettings.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
                const disabling = learning.onChange!(false);
                await settleSettingsCallbacks();
                expect(plugin.saveSettingsPermissions).toHaveBeenCalledTimes(1);
                const enabling = sharing.onChange!(true);
                await settleSettingsCallbacks();
                release();
                await Promise.all([disabling, enabling]);
            } else {
                let confirm!: (value: boolean) => void;
                (confirmUserAction as jest.Mock).mockImplementationOnce(() => new Promise<boolean>(resolve => { confirm = resolve; }));
                const enabling = sharing.onChange!(true);
                await learning.onChange!(false);
                confirm(true);
                await enabling;
            }
            expect(plugin.saveSettingsPermissions).toHaveBeenCalledTimes(1);
            expect(plugin.settings.memoryExtractionEnabled).toBe(false);
            expect(plugin.settings.memoryExtractionIncludeVaultInsights).toBe(false);
            expect(plugin.settings.memoryExtractionConsent.state).toBe('paused');
        });

        it('does not ask for confirmation when disabling AI Memory Extraction', async () => {
            (confirmUserAction as jest.Mock).mockClear();
            const plugin = makePlugin({
                memoryExtractionEnabled: true,
                memoryExtractionIncludeVaultInsights: true,
                memoryExtractionConsent: {
                    state: "confirmed",
                    version: 1,
                    confirmedAt: "2026-06-29T12:00:00.000Z",
                },
            });
            const tab = new SettingTab(makeMockApp() as never, plugin as never);
            tab.containerEl = new MockContainerEl('div') as never;
            tab.display();

            const toggle = getMockSettingRecords()
                .find((r) => r.name === pluginT('plugin.memoryExtraction.settings.enabled.name'))?.toggles[0];
            await toggle!.onChange!(false);

            expect(confirmUserAction).not.toHaveBeenCalled();
            expect(plugin.settings.memoryExtractionEnabled).toBe(false);
            expect(plugin.settings.memoryExtractionIncludeVaultInsights).toBe(false);
            expect(plugin.settings.memoryExtractionConsent).toMatchObject({
                state: "paused",
                version: 1,
                confirmedAt: "2026-06-29T12:00:00.000Z",
            });
            expect(plugin.saveSettings).toHaveBeenCalledTimes(1);
        });

        it('toggling memoryEnabled rebuilds sub-settings without calling display()', async () => {
            const plugin = makePlugin({ memoryEnabled: false });
            const tab = new SettingTab(makeMockApp() as never, plugin as never);
            tab.containerEl = new MockContainerEl('div') as never;
            tab.display();

            const namesBefore = getMockSettingRecords().map(row => row.name);
            expect(namesBefore).not.toContain(pluginT('plugin.settings.memory.askCredits.name'));
            expect(namesBefore).not.toContain(pluginT('plugin.settings.memory.advancedControls.name'));
            const masterToggle = getMockSettingRecords()
                .find((r) => r.name === pluginT('plugin.settings.memory.enabled.name'))?.toggles[0];
            expect(masterToggle?.onChange).toBeDefined();

            const displaySpy = jest.spyOn(tab, 'display');
            const internals = tab as unknown as Phase4Internals;
            const rebuildSpy = jest.spyOn(internals, 'rebuildMemorySubSettings');

            await masterToggle!.onChange!(true);

            expect(displaySpy).not.toHaveBeenCalled();
            expect(rebuildSpy).toHaveBeenCalledTimes(1);
            const namesAfter = getMockSettingRecords().map((r) => r.name);
            expect(namesAfter).not.toContain('Check before preparing Memory again');
            expect(namesAfter).not.toContain('Advanced memory controls');
        });

        it('cancels active preparation synchronously before disabling Memory', async () => {
            const plugin = makePlugin({ memoryEnabled: true });
            plugin.cancelActiveMemoryPreparation.mockImplementation(() => {
                expect(plugin.settings.memoryEnabled).toBe(true);
            });
            const tab = new SettingTab(makeMockApp() as never, plugin as never);
            tab.containerEl = new MockContainerEl('div') as never;
            tab.display();
            const masterToggle = getMockSettingRecords()
                .find((r) => r.name === pluginT('plugin.settings.memory.enabled.name'))?.toggles[0];

            await masterToggle!.onChange!(false);

            expect(plugin.cancelActiveMemoryPreparation).toHaveBeenCalledTimes(1);
            expect(plugin.settings.memoryEnabled).toBe(false);
        });

        it('asks for confirmation before enabling background memory updates', async () => {
            (confirmUserAction as jest.Mock).mockClear();
            const plugin = makePlugin({ showAdvancedMemoryControls: true });
            const tab = new SettingTab(makeMockApp() as never, plugin as never);
            tab.containerEl = new MockContainerEl('div') as never;
            tab.display();

            const toggle = getMockSettingRecords()
                .find((r) => r.name === 'Keep memory updated in background')?.toggles[0];
            expect(toggle?.onChange).toBeDefined();

            setMockConfirmDecision(false);
            await toggle!.onChange!(true);
            expect(plugin.settings.memoryApprovalPolicy).toBe('always');
            expect(toggle!.value).toBe(false);

            setMockConfirmDecision(true);
            await toggle!.onChange!(true);
            expect(confirmUserAction).toHaveBeenCalledTimes(2);
            const options = (confirmUserAction as jest.Mock).mock.calls[1]?.[1] as { message?: string };
            expect(options?.message).toContain('Your notes will not be changed or deleted');
            expect(options?.message).toContain('configured AI provider');
            expect(options?.message).toContain('AI credits or API calls');
            expect(plugin.settings.memoryApprovalPolicy).toBe('auto-refresh-after-prepare');
            expect(plugin.memoryManager.scheduleReconcile).toHaveBeenCalledWith('settings');
            expect(plugin.memoryManager.scheduleAutoFlush).toHaveBeenCalledWith('settings');
        });

        it('does not ask for confirmation when disabling background memory updates', async () => {
            (confirmUserAction as jest.Mock).mockClear();
            const plugin = makePlugin({
                showAdvancedMemoryControls: true,
                memoryApprovalPolicy: 'auto-refresh-after-prepare',
            });
            const tab = new SettingTab(makeMockApp() as never, plugin as never);
            tab.containerEl = new MockContainerEl('div') as never;
            tab.display();

            const toggle = getMockSettingRecords()
                .find((r) => r.name === 'Keep memory updated in background')?.toggles[0];
            await toggle!.onChange!(false);

            expect(confirmUserAction).not.toHaveBeenCalled();
            expect(plugin.settings.memoryApprovalPolicy).toBe('always');
        });

        it('routes manual advanced Memory buttons through the shared action guard', async () => {
            (confirmUserAction as jest.Mock).mockClear();
            setMockConfirmDecision(true);
            const plugin = makePlugin({ showAdvancedMemoryControls: true });
            const tab = new SettingTab(makeMockApp() as never, plugin as never);
            tab.containerEl = new MockContainerEl('div') as never;
            tab.display();

            const clickMemoryButton = async (name: string) => {
                const button = getMockSettingRecords()
                    .find((r) => r.name === name)?.buttons[0];
                expect(button?.onClick).toBeDefined();
                await button!.onClick!();
            };

            await clickMemoryButton('Update memory now');
            await clickMemoryButton('Rebuild memory on this device');
            await clickMemoryButton('Reset local memory copy');
            await clickMemoryButton('Delete old Memory cache files');
            await clickMemoryButton('Show technical memory status');

            expect(plugin.runManualMemoryAction).toHaveBeenCalledTimes(4);
            expect(plugin.memoryManager.updateFromCommand).toHaveBeenCalledTimes(1);
            expect(plugin.memoryManager.prepareFromCommand).toHaveBeenCalledTimes(1);
            expect(plugin.vss.resetLocalIndex).toHaveBeenCalledTimes(1);
            expect(plugin.vss.cleanLegacyJsonCache).toHaveBeenCalledTimes(1);
            expect(plugin.showTechnicalMemoryStatus).toHaveBeenCalledTimes(1);
            expect(confirmUserAction).toHaveBeenCalledTimes(1);
        });

        it('cancels active preparation when explicitly saving an added Memory exclusion', async () => {
            const plugin = makePlugin({ showAdvancedMemoryControls: true });
            plugin.cancelActiveMemoryPreparation.mockImplementation(() => {
                expect(plugin.settings.vssCacheExcludePath).not.toContain('private');
            });
            const tab = new SettingTab(makeMockApp() as never, plugin as never);
            tab.containerEl = new MockContainerEl('div') as never;
            tab.display();
            const row = getMockSettingRecords().find((r) => r.name === 'Memory Exclude Path')!;
            const excludePath = row.texts[0];

            excludePath?.onChange?.(`${plugin.settings.vssCacheExcludePath.join(',')},private`);
            expect(plugin.cancelActiveMemoryPreparation).not.toHaveBeenCalled();
            expect(plugin.settings.vssCacheExcludePath).not.toContain('private');
            sourceScopeButton(row).dispatchEvent('click');
            await settleSettingsCallbacks();

            expect(plugin.cancelActiveMemoryPreparation).toHaveBeenCalledTimes(1);
            expect(plugin.settings.vssCacheExcludePath).toContain('private');
        });
    });

    describe('4c: pre-chat copy', () => {
        it('describes silent first-use and confirmed recovery preparation without internal jargon', () => {
            const plugin = makePlugin();
            const tab = new SettingTab(makeMockApp() as never, plugin as never);
            tab.containerEl = new MockContainerEl('div') as never;
            tab.display();

            const record = getMockSettingRecords()
                .find((r) => r.name === 'Check before preparing Memory again');
            const enabled = getMockSettingRecords()
                .find((r) => r.name === pluginT('plugin.settings.memory.enabled.name'));
            expect(record).toBeUndefined();
            expect(getMockSettingRecords().map(row => row.name))
                .not.toContain(pluginT('plugin.settings.memory.advancedControls.name'));
            expect(enabled?.desc).toContain('prepares Memory quietly in the background');
            expect(enabled?.desc).toContain('PA asks before preparing again');
            expect(enabled?.desc).toContain('configured AI provider');
            expect(enabled?.desc).toContain('API credits or calls');
            expect(enabled?.desc).toContain('notes are not modified or deleted');
            expect(enabled?.desc).toContain('Turn this off');
            // Avoid leaking VSS / RAG / embedding internals into normal copy.
            expect(enabled?.desc).not.toMatch(/vss|rag|embedding|vector|chunk/i);
        });
    });

    describe('4d: new Statistics toggles', () => {
        it('toggling each new control mutates the matching setting and saves', async () => {
            const plugin = makePlugin();
            const tab = new SettingTab(makeMockApp() as never, plugin as never);
            tab.containerEl = new MockContainerEl('div') as never;
            tab.display();

            const records = getMockSettingRecords();
            const sectionCounts = records.find((r) => r.name === 'Show section word counts')!.toggles[0];
            const commentsCount = records.find((r) => r.name === 'Count comments in statistics')!.toggles[0];
            expect(plugin.settings.displaySectionCounts).toBe(false);
            expect(plugin.settings.countComments).toBe(false);
            expect(sectionCounts.value).toBe(false);
            expect(commentsCount.value).toBe(false);
            expect(sectionCounts.onChange).toBeDefined();
            expect(commentsCount.onChange).toBeDefined();

            const beforeSaves = plugin.saveSettings.mock.calls.length;
            await sectionCounts.onChange!(true);
            await commentsCount.onChange!(true);

            expect(plugin.settings.displaySectionCounts).toBe(true);
            expect(plugin.settings.countComments).toBe(true);
            expect(plugin.saveSettings.mock.calls.length).toBe(beforeSaves + 2);
        });
    });

    describe('4f: default-path cleanup', () => {
        it('uses generic defaults that do not leak the original developer\'s vault layout', () => {
            // Prior defaults baked in personal folder names ("9.src", "8.template",
            // "a.subjects", "b.notion") that made no sense as fresh-install seeds.
            expect(DEFAULT_SETTINGS.featuredImagePath).toBe('');
            expect(DEFAULT_SETTINGS.vssCacheExcludePath).toEqual(['.obsidian']);
            expect(DEFAULT_SETTINGS).not.toHaveProperty('modelName');
            expect(DEFAULT_SETTINGS.localGraph.notice).toBe('Opened local graph for current note.');
        });

        it('mergeLoadedSettings preserves a user\'s configured exclusions', () => {
            const merged = mergeLoadedSettings({
                vssCacheExcludePath: ['my/private', 'tmp/'],
                featuredImagePath: 'attachments/ai',
            });
            expect(merged.vssCacheExcludePath).toEqual(['my/private', 'tmp/']);
            expect(merged.featuredImagePath).toBe('attachments/ai');
        });
    });

    describe('4g: featured image settings', () => {
        it('hides legacy image credentials after connections are migrated', () => {
            const plugin = makePlugin({ aiConnections: { schemaVersion: 1, connections: [], defaultConnectionId: null,
                bindings: { chat: { mode: 'inherit' }, embedding: { mode: 'inherit' }, image: { mode: 'inherit' } },
                memorySelection: { revision: 'saved', cause: 'configuration-change' }, migrationVersion: 1 },
                imageGenerationConnectionMode: 'dedicated-wan' });
            const tab = new SettingTab(makeMockApp() as never, plugin as never);
            const container = new MockContainerEl('div');
            tab.containerEl = container as never;
            tab.display();
            openSettingsPage(container, 'image-defaults');
            const names = getMockSettingRecords().map(row => row.name);
            expect(names).not.toContain(pluginT('plugin.settings.imageGeneration.connection.name'));
            expect(names).not.toContain(pluginT('plugin.settings.imageGeneration.token.name'));
            expect(container.findAll('.pa-featured-image-options')).toHaveLength(1);
        });

        it('uses Wan 2.7 Image and one image as new defaults', () => {
            expect(DEFAULT_SETTINGS.featuredImageModel).toBe('wan2.7-image');
            expect(DEFAULT_SETTINGS.numFeaturedImages).toBe(1);
        });

        it('normalizes featured image model settings', () => {
            expect(normalizeFeaturedImageModel(undefined)).toBe('wan2.7-image');
            expect(normalizeFeaturedImageModel('wan2.7-image')).toBe('wan2.7-image');
            expect(normalizeFeaturedImageModel('wan2.7-image-pro')).toBe('wan2.7-image-pro');
            expect(normalizeFeaturedImageModel('wanx2.1-t2i-plus')).toBe('wan2.7-image');
        });

        it.each([
            ['', 1],
            ['2', 2],
            ['4.9', 4],
            ['0', 1],
            [-2, 1],
        ])('normalizes featured image count %p to %p', (input, expected) => {
            expect(normalizeFeaturedImageCount(input)).toBe(expected);
        });

        it('preserves saved image count while old data is merged with defaults', () => {
            const settings = mergeLoadedSettings({ numFeaturedImages: 3 });
            expect(settings.numFeaturedImages).toBe(3);
        });

        it('keeps a multi-provider image count instead of silently reducing it to the Wan limit', () => {
            const openai = { id: 'openai', name: 'OpenAI', providerId: 'openai',
                endpoints: { image: 'https://api.openai.com/v1' }, secretRef: 'pa-openai-offline',
                models: { image: 'gpt-image-2.5-flare' }, options: {}, revision: 1 };
            const aiConnections = { schemaVersion: 1, connections: [openai], defaultConnectionId: openai.id,
                bindings: { chat: { mode: 'inherit' }, embedding: { mode: 'inherit' }, image: { mode: 'inherit' } },
                memorySelection: { revision: 'offline', cause: 'configuration-change' }, migrationVersion: 1 };
            const settings = mergeLoadedSettings({ numFeaturedImages: 10, aiConnections });
            expect(settings.numFeaturedImages).toBe(10);
            // Provider admission owns unsupported counts; persistence must not hide a saved request.
            expect(mergeLoadedSettings({ ...settings, numFeaturedImages: 12 }).numFeaturedImages).toBe(12);
        });

        it.each([
            [undefined, 1],
            [0, 1],
            ['99', 4],
            ['2.8', 2],
            ['not-a-number', 1],
        ])('normalizes loaded featured image count %p to %p', (input, expected) => {
            const settings = mergeLoadedSettings({ numFeaturedImages: input });
            expect(settings.numFeaturedImages).toBe(expected);
        });

        it('retains the folder draft but reloads and saves the featured image model for the new connection', async () => {
            const wan = { ...createConnectionDefaults('dashscope-cn'), id: 'a', name: 'A', secretRef: 'key-a', revision: 1 };
            const openai = { ...createConnectionDefaults('openai'), id: 'b', name: 'B', secretRef: 'key-b', revision: 1 };
            openai.models.sourceImage = 'gpt-image-1';
            const connections: AIConnectionsSettings = {
                schemaVersion: 1, connections: [wan, openai], defaultConnectionId: wan.id,
                bindings: { chat: { mode: 'inherit' }, embedding: { mode: 'inherit' }, image: { mode: 'inherit' } },
                memorySelection: { revision: 'saved', cause: 'configuration-change' }, migrationVersion: 1,
            };
            const plugin = makePlugin({ aiConnections: connections });
            Object.assign(plugin, { getImageGenerationConnection: () =>
                resolveImageGenerationConnection(plugin.settings, { chat: 'chat', dedicated: 'image' }) });
            const updateAIConnection = jest.fn(async (_id: string, _patch: { models: { sourceImage?: string } }) => undefined);
            Object.assign(plugin.getAIConnectionsController(), { updateAIConnection });
            const tab = new SettingTab(makeMockApp() as never, plugin as never);
            const container = new MockContainerEl('div');
            tab.containerEl = container as never;
            tab.display();
            const editor = () => container.querySelector('.pa-featured-image-options')!;
            const model = () => editor().findAll('select')[0];
            const save = () => editor().querySelector('.mod-cta')!.onclick!();
            openSettingsPage(container, 'image-defaults');
            expect(model().value).toBe(wan.models.image);
            model().value = 'wan2.7-image-pro';
            editor().querySelector('input')!.value = 'covers/draft';

            openSettingsPage(container, 'ai-connections', 'image-defaults');
            connections.bindings.image = { mode: 'connection', connectionId: openai.id };
            settingsBack(container);

            expect(settingsDetailPanel(container, 'image-defaults')?.hidden).toBe(false);
            expect(model().value).toBe(openai.models.sourceImage);
            expect(editor().querySelector('input')!.value).toBe('covers/draft');
            await save();
            expect(plugin.saveFeaturedImageDefaults).toHaveBeenCalledWith({ featuredImagePath: 'covers/draft' });
            expect(updateAIConnection).not.toHaveBeenCalled();

            openSettingsPage(container, 'image-defaults');
            model().value = openai.models.image!;
            await save();
            expect(updateAIConnection).toHaveBeenCalledTimes(1);
            expect(updateAIConnection).toHaveBeenCalledWith(openai.id, { models: { sourceImage: openai.models.image } });
        });

        it('opens image defaults as a Settings detail without generating or saving', () => {
            const plugin = makePlugin({ aiProvider: 'qwen', baseURL: PROVIDER_PRESETS.qwen.baseURL });
            const tab = new SettingTab(makeMockApp() as never, plugin as never);
            const container = new MockContainerEl('div');
            tab.containerEl = container as never;
            tab.display();
            expect(plugin.openFeaturedImageOptions).not.toHaveBeenCalled();
            openSettingsPage(container, 'image-defaults');
            const detail = container.findAll('.pa-settings-detail-page')[0];
            expect(detail?.hidden).toBe(false);
            expect(detail?.findAll('.pa-featured-image-options')).toHaveLength(1);
            expect(plugin.openFeaturedImageOptions).not.toHaveBeenCalled();
            expect(plugin.saveSettings).not.toHaveBeenCalled();
        });

    });

});
