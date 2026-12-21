import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { installObsidianDocumentHelpers } from './helpers/obsidian-dom';
import { Component, MarkdownRenderer, MarkdownView, Modal, Notice, Platform, Setting, TFile, type App } from 'obsidian';
import type { ChatAgentStatus, ChatMessage, StreamLLMOptions } from '../src/ai-services/chat-service';
import type { AgentEvent, LegacyAgentEvent, PaAgentMessage } from '../src/ai-services/chat-types';
import { buildMemoryManagementEvidence } from '../src/ai-services/memory-management-evidence';
import { CHAT_MENU_IDLE_CLOSE_MS, formatOperationsPreview, LLMView, PA_CHAT_SUBAGENT_ICON } from '../src/chat/chat-view';
import { mergeContextUsedItems, normalizeContextUsedItems } from '../src/chat/formatters';
import type { NativeMarkdownBridge } from '../src/ui/native-markdown-bridge';
import { UI_RECOVERY_KEY } from '../src/ui/local-recovery';
import { ChatConfirmationModal, ChatHistoryPickerModal, getDistinctChatHistoryPreview } from '../src/chat/modals';
import { getChatRoleIdenticonModel } from '../src/chat/role-identicons';
import { ChatHistoryManager } from '../src/chat/chat-history-manager';
import type { ChatHost } from '../src/chat/ChatHost';
import type { ChatNotificationTarget, MemoryStatusPort } from '../src/memory/MemoryStatusPort';
import { MemoryChatHistoryStore } from '../src/chat/chat-history-store';
import { WritingVersionService } from '../src/chat/writing-versions';
import { WritingRecoveryModal, WritingSaveModal, WritingStyleModal, WritingVersionModal } from '../src/chat/writing-modal';
import { WritingStyleUnavailableError } from '../src/chat/writing-style-service';
import type { WritingVersion } from '../src/chat/writing-types';
import type { WritingSaveAction, PreparedWritingSave } from '../src/chat/writing-save-action';
import {
    ImageManagementModal,
    ImageSourcePickerModal,
    VaultImagePickerModal,
    mountImageManagementContent,
} from '../src/chat/image-management-modal';
import { ImageAttachmentDetailModal } from '../src/chat/image-attachment-view';
import { ImageAssetService } from '../src/chat/image-assets';
import type { ImageGenerationSubmitInput } from '../src/chat/image-generation-service';
import type { ImageGenerationConnection } from '../src/ai-services/image-generation-connection';
import { ImagePreacceptError, type ImageGenerationTask } from '../src/chat/image-generation-types';
import { createCreateImageTool, type ChatToolContext } from '../src/ai-services/chat-tools';
import { PaAgentContextOverflowError } from '../src/ai-services/context';
import { ChatImageRequestError } from '../src/ai-services/image-capability';
import { collectActionStates, projectActionStates } from '../src/ai-services/pa-agent-result-facts';
import { additionalHistoricalActionStates } from '../src/ai-services/pa-agent-action-history';
import { createCooperativeTask } from '../src/ai-services/cooperative-task';
import { OPERATIONS_BLOCKED_MESSAGE, OPERATIONS_STAGED_MESSAGE } from '../src/ai-services/operations/operations-tool-provider';
import { OperationsService } from '../src/ai-services/operations/operations-service';
import { createAiServiceHost } from '../src/tests/factories/host-factory';
import type { MemoryMaintenancePlan, MemoryStatusSnapshot } from '../src/memory-manager';
import type { PageletChatHandoffContext, PageletReadingTarget } from '../src/ai-services/pagelet-handoff';
import type { ComposerDraft, ComposerImageTextSource } from '../src/chat/composer-draft';
import type { ConversationPersistence } from '../src/chat/ConversationPersistence';
import type { MessageImage } from '../src/chat/image-types';
import type { GenerationInputSnapshotV1, GenerationInputSnapshotV2 } from '../src/ai-services/generation-input-snapshot';
import { completeInputLineage, toGenerationInputLineage } from '../src/ai-services/input-lineage';
import type {
    OperationsControllerEvent,
    OperationsExecutionResult,
    OperationsIntent,
    PreparedOperation,
    UndoResult,
} from '../src/ai-services/operations/types';

jest.mock('obsidian');
jest.mock('../src/chat/modals', () => ({
    ...jest.requireActual<typeof import('../src/chat/modals')>('../src/chat/modals'),
    // Turn-lifecycle cases assume confirmation; modal rendering is tested separately below.
    confirmChatAction: jest.fn(async () => true),
}));

type StreamCall = {
    prompt: string;
    onChunk: (chunk: string) => void;
    signal?: AbortSignal;
    chatHistory?: unknown[];
    options: StreamLLMOptions;
    resolve: () => void;
    reject: (error: unknown) => void;
};

type AnimationFrameCall = {
    id: number;
    callback: FrameRequestCallback;
    cancelled: boolean;
};

type MockRect = {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
};

const mockStreamLLM = jest.fn<(
    prompt: string,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
    chatHistory?: unknown[],
    options?: StreamLLMOptions,
) => Promise<void>>();
const mockOperationsListeners = new Set<(event: OperationsControllerEvent) => void>();
const mockSubscribeOperations = (listener: (event: OperationsControllerEvent) => void) => {
    mockOperationsListeners.add(listener);
    return () => mockOperationsListeners.delete(listener);
};
const emitOperationsExecution = (result: OperationsExecutionResult) => {
    for (const listener of mockOperationsListeners) listener({ type: "intent-result", result });
};
const mockCancelPendingOperations = jest.fn<() => void>();
const mockUndoOperations = jest.fn<(receiptIds: readonly string[]) => Promise<UndoResult[]>>();
type MockUndoOperationsRequestInput = { runId: string; intentIds: readonly string[]; signal?: AbortSignal; isSourceCurrent(this: void): boolean };
const mockUndoOperationsRequest = jest.fn<(input: MockUndoOperationsRequestInput) => Promise<UndoResult[]>>();
const mockDisposeChatService = jest.fn<() => void>();
const mockResetChatContext = jest.fn<() => void>();
const mockGetChatContextWindow = jest.fn<() => {
    routeKey: string;
    contextWindowTokens: number;
    windowSource: 'manual' | 'verified' | 'default';
}>(() => ({
    routeKey: 'openai:gpt-test',
    contextWindowTokens: 200_000,
    windowSource: 'default',
}));
type ChatContextWindowListener = Parameters<NonNullable<ChatHost['onChatContextWindowChanged']>>[0];
const mockValidatePageletHandoff = jest.fn(async () => true);
const mockUnmountOperationsDiff = jest.fn();
jest.mock('react-dom/client', () => {
    const ReactDOMServer = require('react-dom/server') as {
        renderToStaticMarkup: (element: unknown) => string;
    };
    return {
        createRoot: jest.fn((container: unknown) => {
            const target = container as { setText?: (text: string) => void };
            return {
                render: (element: unknown) => {
                    target.setText?.(ReactDOMServer.renderToStaticMarkup(element));
                },
                unmount: () => {
                    mockUnmountOperationsDiff();
                },
            };
        }),
    };
});
jest.mock('../src/ai-services/chat-service', () => ({
    ChatService: jest.fn().mockImplementation(() => ({
        streamLLM: mockStreamLLM,
        cancelPendingOperations: mockCancelPendingOperations,
        undoOperations: mockUndoOperations,
        undoOperationsRequest: mockUndoOperationsRequest,
        subscribeOperations: mockSubscribeOperations,
        refreshOperationsActionState: (state: unknown) => state,
        registerOperationsContextPersistence: () => {},
        dispose: mockDisposeChatService,
        resetContext: mockResetChatContext,
        getChatContextWindow: mockGetChatContextWindow,
        validatePageletHandoff: mockValidatePageletHandoff,
    })),
}));

jest.mock('../src/chat/operations-review/mount', () => {
    const actual = jest.requireActual('../src/chat/operations-review/mount') as {
        mountOperationsDiff: (container: never, options: never) => {
            update(options: never): void;
            unmount(): void;
        };
    };
    return {
        mountOperationsDiff: jest.fn((container: never, options: never) => {
            const handle = actual.mountOperationsDiff(container, options);
            return {
                update: jest.fn((nextOptions: never) => handle.update(nextOptions)),
                unmount: () => handle.unmount(),
            };
        }),
    };
});
const mountOperationsDiffMock = jest.requireMock('../src/chat/operations-review/mount') as {
    mountOperationsDiff: jest.Mock;
};

// The legacy Chat suite uses a lightweight DOM mock rather than jsdom. Keep its
// business-action coverage at the new mount boundary; real React node identity
// and lease continuity are covered by the focused image-task suite.
jest.mock('../src/chat/ui/image-task-mount', () => {
    type Props = import('../src/chat/ui/ImageTaskCard').ImageTaskCardProps;
    const mounts: Array<{
        container: HTMLElement;
        props: Props;
        update: jest.Mock<(next: Props) => void>;
        unmount: jest.Mock;
    }> = [];
    return {
        mounts,
        mountImageTaskCard: jest.fn((container: HTMLElement, props: Props) => {
            const record = {
                container, props,
                update: jest.fn((next: Props) => { record.props = next; }),
                unmount: jest.fn(),
            };
            mounts.push(record);
            return record;
        }),
    };
});

const imageTaskMountMock = jest.requireMock('../src/chat/ui/image-task-mount') as {
    mounts: Array<{
        container: HTMLElement;
        props: import('../src/chat/ui/ImageTaskCard').ImageTaskCardProps;
        update: jest.Mock;
        unmount: jest.Mock;
    }>;
};

function imageTaskMount(taskId: string) {
    const mount = [...imageTaskMountMock.mounts].reverse().find(record => record.props.task.taskId === taskId);
    if (!mount) throw new Error(`Missing image task mount: ${taskId}`);
    return mount;
}

jest.mock('../src/share-card/share-card-modal', () => {
    const mockOpen = jest.fn();
    return {
        ShareCardModal: jest.fn((_app: unknown, _data: unknown) => ({ open: mockOpen })),
        mockOpen,
    };
});

const shareCardModalMock = jest.requireMock('../src/share-card/share-card-modal') as {
    ShareCardModal: jest.Mock;
    mockOpen: jest.Mock;
};
const mockShareCardModalConstructor = shareCardModalMock.ShareCardModal;
const mockShareCardModalOpen = shareCardModalMock.mockOpen;

jest.mock('../src/utils', () => ({
    isPluginEnabled: jest.fn(() => false),
}));

// Load the real ChatService module once before timed cases; its dependency cold load
// should not consume the first Operations completion scenario's Jest deadline.
const { ChatService: RealChatService } = jest.requireActual<typeof import('../src/ai-services/chat-service')>(
    '../src/ai-services/chat-service',
);

type ClassInput = string | string[];
type CreateOptions = ClassInput | {
    cls?: ClassInput;
    text?: string;
    attr?: Record<string, string>;
};

class MockClassList {
    private classes = new Set<string>();

    add(...tokens: string[]) {
        for (const token of tokens) {
            for (const className of token.split(/\s+/).filter(Boolean)) {
                this.classes.add(className);
            }
        }
    }

    remove(...tokens: string[]) {
        for (const token of tokens) {
            for (const className of token.split(/\s+/).filter(Boolean)) {
                this.classes.delete(className);
            }
        }
    }

    replace(oldToken: string, newToken: string) {
        if (!this.classes.has(oldToken)) return false;
        this.classes.delete(oldToken);
        this.classes.add(newToken);
        return true;
    }

    contains(token: string) {
        return this.classes.has(token);
    }
}

class MockElement {
    readonly tagName: string;
    namespaceURI = 'http://www.w3.org/1999/xhtml';
    readonly classList = new MockClassList();
    readonly children: MockElement[] = [];
    readonly attributes = new Map<string, string>();
    readonly dataset: Record<string, string> = {};
    readonly listeners = new Map<string, Array<(event: unknown) => void>>();
    readonly style = {
        values: new Map<string, string>(),
        setProperty: (name: string, value: string) => {
            this.style.values.set(name, value);
        },
        removeProperty: (name: string) => {
            const value = this.style.values.get(name) ?? '';
            this.style.values.delete(name);
            return value;
        },
        getPropertyValue: (name: string) => this.style.values.get(name) ?? '',
    };
    parentElement: MockElement | null = null;
    ownerDocument = globalThis.document;
    isConnected = true;
    textContent = '';
    private _value = '';
    disabled = false;
    hidden = false;
    scrollHeight = 120;
    scrollTop = 0;
    scrollLeft = 0;
    clientWidth = 600;
    clientHeight = 80;
    boundingRect: MockRect | null = null;
    id = '';
    readonly scrollToCalls: Array<{ top?: number; behavior?: ScrollBehavior }> = [];
    href = '';
    onclick: ((event: { stopPropagation: () => void; preventDefault: () => void }) => void | Promise<void>) | null = null;
    onkeydown: ((event: { key: string; preventDefault: () => void }) => void) | null = null;

    private _className = '';

    constructor(tagName: string) {
        this.tagName = tagName.toLowerCase();
    }

    get className() {
        return this._className;
    }

    get nextSibling(): MockElement | null {
        if (!this.parentElement) return null;
        const nextIndex = this.parentElement.children.indexOf(this) + 1;
        return this.parentElement.children[nextIndex] ?? null;
    }

    set className(value: string) {
        this._className = value;
        for (const cls of value.split(/\s+/).filter(Boolean)) {
            this.classList.add(cls);
        }
    }

    addClass(...classes: string[]) {
        this.classList.add(...classes);
    }

    removeClass(...classes: string[]) {
        this.classList.remove(...classes);
    }

    createDiv(options?: CreateOptions) {
        return this.createChild('div', options);
    }

    createEl(tagName: string, options?: CreateOptions) {
        return this.createChild(tagName, options);
    }

    createSpan(options?: CreateOptions) {
        return this.createChild('span', options);
    }

    get value() {
        return this._value;
    }

    get open(): boolean | undefined {
        return this.tagName === 'details' ? this.attributes.has('open') : undefined;
    }

    set open(value: boolean) {
        if (value) this.setAttribute('open', '');
        else this.removeAttribute('open');
    }

    set value(value: string) {
        this._value = value;
        this.dispatchEvent('input');
    }

    addEventListener(type: string, listener: (event: unknown) => void) {
        const listeners = this.listeners.get(type) ?? [];
        listeners.push(listener);
        this.listeners.set(type, listeners);
    }

    removeEventListener(type: string, listener: (event: unknown) => void) {
        const listeners = this.listeners.get(type);
        if (!listeners) return;
        const index = listeners.indexOf(listener);
        if (index !== -1) listeners.splice(index, 1);
    }

    remove() {
        if (this.parentElement) {
            this.parentElement.removeChild(this);
        }
    }

    closest(selector: string): MockElement | null {
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        let current: MockElement | null = this.parentElement;
        while (current) {
            if (matchesSelector(current, selector)) return current;
            current = current.parentElement;
        }
        return null;
    }

    contains(candidate: MockElement | null): boolean {
        let current = candidate;
        while (current) {
            if (current === this) return true;
            current = current.parentElement;
        }
        return false;
    }

    querySelector<T extends MockElement = MockElement>(selector: string): T | null {
        return walk(this, (el) => el !== this && matchesSelector(el, selector)) as T | null;
    }

    dispatchEvent(type: string, event: unknown = {}) {
        for (const listener of this.listeners.get(type) ?? []) {
            listener(event);
        }
        if (type === 'keydown' && this.onkeydown) {
            this.onkeydown(event as { key: string; preventDefault: () => void });
        }
    }

    focus() {
        const documentLike = globalThis.document as unknown as { activeElement?: MockElement } | undefined;
        if (documentLike && typeof documentLike === 'object') {
            documentLike.activeElement = this;
        }
    }

    click(detail = 0) {
        if (this.disabled) return undefined;
        const event = {
            target: this,
            currentTarget: this,
            detail,
            stopPropagation: () => { },
            preventDefault: () => { },
            defaultPrevented: false,
        };
        this.dispatchEvent('click', event);
        if (!this.onclick) return undefined;
        return this.onclick(event);
    }

    empty() {
        for (const child of this.children) {
            child.parentElement = null;
        }
        this.children.length = 0;
        this.textContent = '';
    }

    replaceChildren(...children: MockElement[]) {
        for (const child of this.children) child.parentElement = null;
        this.children.length = 0;
        this.textContent = '';
        for (const child of children) this.appendChild(child);
    }

    setText(text: string) {
        this.textContent = text;
    }

    setAttribute(name: string, value: string) {
        this.attributes.set(name, value);
    }

    setAttr(name: string, value: string) {
        this.setAttribute(name, value);
    }

    setCssProps(props: Record<string, string>) {
        for (const [name, value] of Object.entries(props)) {
            if (value === '') {
                this.style.removeProperty(name);
            } else {
                this.style.setProperty(name, value);
            }
        }
    }

    setCssStyles(styles: Partial<CSSStyleDeclaration>) {
        for (const [name, value] of Object.entries(styles)) {
            if (typeof value === 'string') {
                this.style.setProperty(name, value);
            }
        }
    }

    getAttribute(name: string) {
        return this.attributes.get(name) ?? null;
    }

    removeAttribute(name: string) {
        this.attributes.delete(name);
    }

    querySelectorAll(selector: string) {
        if (selector === '[data-pa-reading-id]' || selector === '[data-pa-reading-disclosure]') {
            return walkAll(this, el => el.getAttribute(selector.slice(1, -1)) !== null);
        }
        if (selector === '.mermaid, .block-language-mermaid') {
            return walkAll(this, (el) =>
                el.classList.contains('mermaid') || el.classList.contains('block-language-mermaid')
            );
        }
        if (selector === 'svg') {
            return walkAll(this, (el) => el.tagName === 'svg');
        }
        if (selector === '.callout[data-callout="personal-assistant-ai"]') {
            return walkAll(this, (el) =>
                el.classList.contains('callout') && el.getAttribute('data-callout') === 'personal-assistant-ai'
            );
        }
        if (selector === 'a.internal-link') {
            return walkAll(this, (el) => el.tagName === 'a' && el.classList.contains('internal-link'));
        }
        if (selector === 'a.tag') {
            return walkAll(this, (el) => el.tagName === 'a' && el.classList.contains('tag'));
        }
        if (selector.startsWith('.') && !selector.includes(',') && !selector.includes(' ')) {
            return walkAll(this, (el) => el.classList.contains(selector.slice(1)));
        }
        return [] as MockElement[];
    }

    findAll(selector: string) {
        return this.querySelectorAll(selector);
    }

    scrollTo(options: { top?: number; behavior?: ScrollBehavior }) {
        this.scrollToCalls.push(options);
        this.scrollTop = options.top ?? this.scrollTop;
    }

    getBoundingClientRect() {
        return this.boundingRect ?? {
            left: 0,
            top: 0,
            right: this.clientWidth,
            bottom: this.clientHeight,
            width: this.clientWidth,
            height: this.clientHeight,
        };
    }

    removeChild(child: MockElement) {
        const index = this.children.indexOf(child);
        if (index === -1) {
            throw new Error('Child not found');
        }
        this.children.splice(index, 1);
        child.parentElement = null;
        return child;
    }

    appendChild(child: MockElement) {
        if (child.parentElement) {
            child.parentElement.removeChild(child);
        }
        child.parentElement = this;
        this.children.push(child);
        return child;
    }

    insertBefore(child: MockElement, referenceChild: MockElement | null) {
        if (referenceChild === null) {
            return this.appendChild(child);
        }
        if (child.parentElement) {
            child.parentElement.removeChild(child);
        }
        const index = this.children.indexOf(referenceChild);
        if (index === -1) {
            throw new Error('Reference child not found');
        }
        child.parentElement = this;
        this.children.splice(index, 0, child);
        return child;
    }

    private createChild(tagName: string, options?: CreateOptions) {
        const child = new MockElement(tagName);
        child.parentElement = this;
        this.children.push(child);
        this.applyOptions(child, options);
        return child;
    }

    private applyOptions(child: MockElement, options?: CreateOptions) {
        if (!options) return;
        if (typeof options === 'string' || Array.isArray(options)) {
            this.addClasses(child, options);
            return;
        }
        if (options.cls) this.addClasses(child, options.cls);
        if (options.text) child.textContent = options.text;
        if (options.attr) {
            for (const [name, value] of Object.entries(options.attr)) {
                child.setAttribute(name, value);
            }
        }
    }

    private addClasses(child: MockElement, input: ClassInput) {
        const values = Array.isArray(input) ? input : [input];
        child.classList.add(...values);
    }
}

function withMockDomHelpers<T extends object>(properties: T) {
    const existingDocumentElement = (properties as { documentElement?: unknown }).documentElement;
    const documentElement = 'documentElement' in properties
        ? existingDocumentElement
        : { clientWidth: 1000, clientHeight: 800 };
    const documentLike = Object.assign(properties, {
        addEventListener: 'addEventListener' in properties ? properties.addEventListener : () => {},
        removeEventListener: 'removeEventListener' in properties ? properties.removeEventListener : () => {},
        documentElement,
        createElement: 'createElement' in properties
            ? properties.createElement as (tagName: string) => MockElement
            : (tagName: string) => new MockElement(tagName),
        createElementNS: (namespace: string, tagName: string) => {
            const element = new MockElement(tagName);
            element.namespaceURI = namespace;
            return element;
        },
    });
    return installObsidianDocumentHelpers(documentLike);
}

function matchesSelector(el: MockElement, selector: string): boolean {
    if (selector.startsWith('.')) {
        return el.classList.contains(selector.slice(1));
    }
    if (selector.startsWith('[data-type=')) {
        const value = selector.match(/\[data-type="(.+)"\]/)?.[1];
        return value ? el.getAttribute('data-type') === value : false;
    }
    return el.tagName === selector;
}

function walk(root: MockElement, predicate: (el: MockElement) => boolean): MockElement | null {
    if (predicate(root)) return root;
    for (const child of root.children) {
        const found = walk(child, predicate);
        if (found) return found;
    }
    return null;
}

function walkAll(root: MockElement, predicate: (el: MockElement) => boolean, results: MockElement[] = []): MockElement[] {
    if (predicate(root)) results.push(root);
    for (const child of root.children) {
        walkAll(child, predicate, results);
    }
    return results;
}

function getTextArea(root: MockElement) {
    const textArea = walk(root, (el) => el.tagName === 'textarea');
    if (!textArea) throw new Error('textarea not found');
    return textArea;
}

function getButtonByText(root: MockElement, text: string) {
    const button = walk(root, (el) => el.tagName === 'button' && (el.textContent === text || allText(el) === text));
    if (!button) throw new Error(`button not found: ${text}`);
    return button;
}

function getButtonsByText(root: MockElement, text: string) {
    return walkAll(root, (el) => el.tagName === 'button' && (el.textContent === text || allText(el) === text));
}

function getButtonByClass(root: MockElement, className: string) {
    const button = walk(root, (el) => el.tagName === 'button' && el.classList.contains(className));
    if (!button) throw new Error(`button not found: ${className}`);
    return button;
}

function getButtonsByClass(root: MockElement, className: string) {
    return walkAll(root, (el) => el.tagName === 'button' && el.classList.contains(className));
}

function getLinkByText(root: MockElement, text: string) {
    const link = walk(root, (el) => el.tagName === 'a' && allText(el) === text);
    if (!link) throw new Error(`link not found: ${text}`);
    return link;
}

function getElementByClass(root: MockElement, className: string) {
    const element = walk(root, (el) => el.classList.contains(className));
    if (!element) throw new Error(`element not found: ${className}`);
    return element;
}

function getElementsByClass(root: MockElement, className: string) {
    return walkAll(root, (el) => el.classList.contains(className));
}

function getResponseDiv(view: LLMView) {
    return view.responseDiv as unknown as MockElement;
}

function prefillWriting(view: LLMView, prompt: string): boolean {
    return view.prefillComposer(`@Writing ${prompt}`);
}

function allText(root: MockElement): string {
    return [root.textContent, ...root.children.map(allText)].join('');
}

function getVisibleChatNotifications(root: MockElement): MockElement[] {
    return walkAll(root, element => {
        if (!element.classList.contains('pa-chat-notification')) return false;
        let current: MockElement | null = element;
        while (current) {
            if (current.hidden) return false;
            current = current.parentElement;
        }
        return true;
    });
}

function visibleChatNotificationByText(root: MockElement, text: string): MockElement[] {
    return getVisibleChatNotifications(root).filter(element => allText(element).includes(text));
}

function getChatNotificationTarget(
    plugin: { createChatService: jest.Mock },
    callIndex = 0,
): ChatNotificationTarget {
    const target = plugin.createChatService.mock.calls[callIndex]?.[0] as ChatNotificationTarget | undefined;
    if (!target) throw new Error('Chat service target was not passed');
    return target;
}

function getRoleIdenticonShapeSignature(root: MockElement, className: string): string {
    const identicon = getElementByClass(root, className);
    return getElementsByClass(identicon, 'pa-chat-role-identicon-filled-cell')
        .map((cell) => `${cell.getAttribute('x')}:${cell.getAttribute('y')}`)
        .sort()
        .join('|');
}

function getCssRuleBlock(css: string, selector: string): string {
    const start = css.indexOf(`${selector} {`);
    if (start === -1) {
        throw new Error(`CSS rule not found: ${selector}`);
    }
    const blockStart = css.indexOf('{', start);
    const blockEnd = css.indexOf('\n}', blockStart);
    if (blockStart === -1 || blockEnd === -1) {
        throw new Error(`CSS rule block not found: ${selector}`);
    }
    return css.slice(blockStart + 1, blockEnd);
}

function expectVisible(button: MockElement, visibleClass: string, hiddenClass: string) {
    expect(button.classList.contains(visibleClass)).toBe(true);
    expect(button.classList.contains(hiddenClass)).toBe(false);
}

function expectHidden(button: MockElement, visibleClass: string, hiddenClass: string) {
    expect(button.classList.contains(visibleClass)).toBe(false);
    expect(button.classList.contains(hiddenClass)).toBe(true);
}

function flushPromises() {
    return new Promise<void>((resolve) => setImmediate(resolve));
}

async function waitForTurnCompletion(view: LLMView) {
    // Writing finalization awaits native hashing and persistence across event-loop turns.
    const deadline = Date.now() + 2000;
    while (view.abortController !== null && Date.now() < deadline) await flushPromises();
    expect(view.abortController).toBeNull();
}

async function waitForStreamCallCount(calls: StreamCall[], count: number) {
    const deadline = Date.now() + 2000;
    while (calls.length < count && Date.now() < deadline) await flushPromises();
    expect(calls).toHaveLength(count);
}

function createPageletHandoffContext(body = `# Verified insight\n\n${"Complete evidence. ".repeat(40)}`): PageletChatHandoffContext {
    return {
        version: 1,
        id: 'pagelet-cache-1',
        body,
        anchor: {
            path: 'projects/anchor.md',
            mtime: 10,
            size: 100,
            contentHash: 'anchor-hash',
        },
        sources: [
            { path: 'research/a.md', mtime: 11, size: 101, contentHash: 'a-hash' },
            { path: 'research/b.md', mtime: 12, size: 102, contentHash: 'b-hash' },
        ],
        sourceRefs: [
            { path: 'research/a.md', title: 'Source A' },
            { path: 'research/b.md', title: 'Source B' },
        ],
        webUrls: ['https://example.com/a', 'https://example.com/b'],
        whyNow: ['The anchor changed.', 'The sources now agree.'],
        triggerReason: 'explicit',
        preparedAt: 1_700_000_000_000,
        pipelineVersion: 'pagelet-deep-discover-v1',
        bodyHash: 'a'.repeat(64),
    };
}

function createWritableChatHistoryManager(options: {
    recordTurnError?: Error;
    clearPointerError?: Error;
} = {}) {
    let activeConversationId: string | null = null;
    const createdConversation = {
        id: 'conv_pagelet_handoff',
        title: 'Current conversation',
        createdAt: '2026-08-01T00:00:00.000Z',
        updatedAt: '2026-08-01T00:00:00.000Z',
        turnCount: 0,
        preview: 'Current prompt',
    };
    return {
        initialize: jest.fn(async () => undefined),
        isAvailable: jest.fn(() => true),
        getActiveConversationId: jest.fn(async () => activeConversationId),
        reserveConversationId: jest.fn(() => createdConversation.id),
        startConversation: jest.fn(async () => {
            activeConversationId = createdConversation.id;
            return createdConversation;
        }),
        recordTurn: jest.fn(async (_input: unknown) => {
            if (options.recordTurnError) throw options.recordTurnError;
            return { ...createdConversation, turnCount: 1 };
        }),
        maybePrune: jest.fn(async () => []),
        setActiveConversationId: jest.fn(async (id: string | null) => {
            if (id === null && options.clearPointerError) throw options.clearPointerError;
            activeConversationId = id;
        }),
    };
}

function emitCanonical(call: StreamCall, event: AgentEvent) {
    call.options.onLifecycleEvent?.(event);
}

function canonicalEvent(overrides: Partial<AgentEvent> & { type: AgentEvent['type'] }): AgentEvent {
    return {
        version: 2,
        runId: 'run_ui_1',
        turnId: overrides.type === 'agent_start' || overrides.type === 'agent_end' ? '__run__' : 'turn_1',
        scope: overrides.type === 'agent_start' || overrides.type === 'agent_end' ? 'run' : 'turn',
        seq: 1,
        timestamp: 100,
        ...overrides,
    } as AgentEvent;
}

function writingGenerationInput(path?: string): GenerationInputSnapshotV1 {
    return {
        schemaVersion: 1,
        inputPurpose: 'writing',
        task: path ? { state: 'identified', sources: [{
            purpose: 'task_material', kind: 'context-used', boundary: 'read-only-tool',
            dedupKey: `note:${path}`, revision: {
                state: 'identified', scope: 'current_process', path, mtime: 10, size: 20,
            },
        }] } : { state: 'none', sources: [] },
        personal: { state: 'none' },
        insights: { state: 'none' },
        style: { state: 'none' },
        images: [],
        parent: { state: 'none' },
        pagelet: { state: 'none' },
    };
}

function assistantMessage(
    id: string,
    content: Extract<PaAgentMessage, { role: 'assistant' }>['content'],
): Extract<PaAgentMessage, { role: 'assistant' }> {
    return {
        role: 'assistant',
        id,
        content,
        timestamp: 100,
    };
}

function toolResultMessage(
    id: string,
    overrides: Partial<Extract<PaAgentMessage, { role: 'toolResult' }>> = {},
): Extract<PaAgentMessage, { role: 'toolResult' }> {
    return {
        role: 'toolResult',
        id,
        toolCallId: 'call_memory',
        toolName: 'search_memory',
        isError: false,
        timestamp: 100,
        content: {
            promptText: '{"tool":"search_memory","status":"ok"}',
            previewText: 'Selected Memory: launch.md',
            includeInNextPrompt: true,
            sourceRecords: [{
                kind: 'memory-reference',
                dedupKey: 'memory:launch.md',
                path: 'memory/launch.md',
                sourceBoundary: 'memory',
                citationEligible: true,
            }],
            contextUsed: [{
                category: 'memory',
                label: 'Selected Memory',
                detail: '1 selected note',
                sources: [{ path: 'memory/launch.md' }],
                citationEligible: true,
            }],
        },
        ...overrides,
    };
}

function mockRenderedMemoryCallout() {
    (MarkdownRenderer.render as unknown as jest.Mock<(app: unknown, markdown: string, el: MockElement) => void | Promise<void>>).mockImplementation((_app: unknown, markdown: string, el: MockElement) => {
        el.setText(markdown.replace(/\n+---\s*\n>\s*\[!personal-assistant-ai\]-\s*Memory references\b[\s\S]*$/i, ''));
        if (/>\s*\[!personal-assistant-ai\]-\s*Memory references\b/i.test(markdown)) {
            const callout = el.createDiv({
                cls: 'callout',
                attr: { 'data-callout': 'personal-assistant-ai' },
            });
            callout.setText('Memory references');
            for (const linkMatch of markdown.matchAll(/\[\[([^\]]+)\]\]/g)) {
                const href = linkMatch[1].split('|')[0].trim();
                const link = callout.createEl('a', {
                    text: href,
                    cls: 'internal-link',
                    attr: { href },
                });
                link.setAttribute('data-href', href);
            }
        }
    });
}

const createdViews = new Set<LLMView>();

afterEach(async () => {
    const views = Array.from(createdViews);
    createdViews.clear();
    await Promise.all(views.map(async (view) => {
        await view.onClose();
    }));
});

function createView(options: {
    withMarkdownLeaf?: boolean;
    panelWidth?: number;
    chatHistoryManager?: unknown;
    setupIssue?: string | null;
    inlineSetup?: boolean;
    tokenState?: 'unknown' | 'present' | 'missing';
    setupResult?: { ok: true } | { ok: false; code: 'invalid_configuration' | 'token_required' | 'token_save_failed' | 'settings_save_failed' | 'compensation_failed' };
    operationsEnabled?: boolean;
} = {}) {
    const containerEl = new MockElement('div');
    containerEl.clientWidth = options.panelWidth ?? 600;
    const workspaceHandlers = new Map<string, Array<(...args: unknown[]) => void>>();
    const memoryStatusListeners = new Set<() => void | Promise<void>>();
    const settingsChangeListeners = new Set<() => void | Promise<void>>();
    const chatContextWindowListeners = new Set<ChatContextWindowListener>();
    let setupIssue = options.setupIssue ?? null;
    let tokenState = options.tokenState ?? 'missing';
    const editor = {
        getCursor: jest.fn((_side?: 'from' | 'to' | 'head' | 'anchor') => ({ line: 0, ch: 0 })),
        getValue: jest.fn(() => ''),
        getSelection: jest.fn(() => ''),
        posToOffset: jest.fn((position: { ch?: number }) => position.ch ?? 0),
        replaceRange: jest.fn(),
    };
    const markdownLeaf = {
        view: new MarkdownView(editor as unknown as ConstructorParameters<typeof MarkdownView>[0]),
    };
    const markdownFile = { path: '0.unsorted/Dog.md', basename: 'Dog', extension: 'md' };
    const localValues = new Map<string, string>();
    const app = {
        loadLocalStorage: jest.fn((key: string) => localValues.has(key) ? JSON.parse(localValues.get(key)!) : null),
        saveLocalStorage: jest.fn((key: string, data: unknown | null) => {
            if (data === null) localValues.delete(key);
            else localValues.set(key, JSON.stringify(data));
        }),
        workspace: {
            getActiveFile: jest.fn(() => options.withMarkdownLeaf ? markdownFile : null),
            getActiveViewOfType: jest.fn(() => options.withMarkdownLeaf ? markdownLeaf.view : null),
            getMostRecentLeaf: jest.fn(() => options.withMarkdownLeaf ? markdownLeaf : null),
            getLeavesOfType: jest.fn(() => options.withMarkdownLeaf ? [markdownLeaf] : []),
            setActiveLeaf: jest.fn(),
            openLinkText: jest.fn(async (_linktext: string, _sourcePath: string, _newLeaf?: boolean | string) => undefined),
            on: jest.fn((eventName: string, callback: (...args: unknown[]) => void) => {
                const handlers = workspaceHandlers.get(eventName) ?? [];
                handlers.push(callback);
                workspaceHandlers.set(eventName, handlers);
                return { eventName, callback };
            }),
            trigger: jest.fn(),
        },
        vault: {
            getName: jest.fn(() => 'test'),
            getAbstractFileByPath: jest.fn(() => null),
            cachedRead: jest.fn(async () => ''),
        },
        setting: {
            open: jest.fn(),
            openTabById: jest.fn(),
        },
    };
    const plugin = {
        app,
        isOperationsAgentEnabled: options.operationsEnabled === true,
        settings: {
            debug: false,
            memoryEnabled: true,
            memoryApprovalPolicy: 'always',
            aiProvider: 'openai',
            baseURL: '',
            chatModelName: 'gpt-test',
            embeddingModelName: 'embed-test',
            operationsProactiveSaveSuggestionsEnabled: true,
        },
        chatHistoryManager: options.chatHistoryManager,
        registerOperationsReviewSession: jest.fn(),
        openOperationsReview: jest.fn(async (_reviewId: string) => undefined),
        invalidateOperationsReviewSession: jest.fn(),
        verifyImageTextSource: jest.fn<NonNullable<ChatHost['verifyImageTextSource']>>(async () => undefined),
        isImageTextSourceCurrent: jest.fn<NonNullable<ChatHost['isImageTextSourceCurrent']>>(() => true),
        isImagePromptOriginCurrent: jest.fn<NonNullable<ChatHost['isImagePromptOriginCurrent']>>(() => true),
        prepareFeaturedImagePrompt: jest.fn<NonNullable<ChatHost['prepareFeaturedImagePrompt']>>(async () => 'PREPARED-DEFAULT'),
        getImageGenerationOptions: jest.fn(() => ({
            model: 'wan2.7-image' as const,
            count: 1 as const,
            attachmentPathHint: '',
        })),
        confirmFeaturedImageTextPreparationFirstUse: jest.fn(async () => true),
        prepareWritingRecoverySources: jest.fn<NonNullable<ChatHost['prepareWritingRecoverySources']>>(async () => ({ isCurrent: () => true })),
        memoryStatus: {
            getMaintenancePlan: jest.fn(async (): Promise<MemoryMaintenancePlan> => ({
                reason: 'ready',
                action: 'none',
                notesToCheck: 0,
                requiresApproval: false,
                canAnswerNow: true,
            })),
            prepareFromCommand: jest.fn<MemoryStatusPort['prepareFromCommand']>(async () => undefined),
            updateFromCommand: jest.fn<MemoryStatusPort['updateFromCommand']>(async () => undefined),
            getStatusSnapshot: jest.fn((): MemoryStatusSnapshot => ({
                enabled: true,
                status: 'unknown',
                dirtyCount: 0,
                verificationPending: 0,
            })),
            showPreparationProgress: jest.fn<MemoryStatusPort['showPreparationProgress']>(() => false),
            showTechnicalStatus: jest.fn<MemoryStatusPort['showTechnicalStatus']>(() => undefined),
            onStatusChanged: jest.fn((listener: () => void | Promise<void>) => {
                memoryStatusListeners.add(listener);
                return () => {
                    memoryStatusListeners.delete(listener);
                };
            }),
        },
        getAISetupIssue: jest.fn(() => setupIssue),
        ...(options.inlineSetup ? {
            getAIReadiness: jest.fn(() => {
                const issue = setupIssue === null
                    ? null
                    : setupIssue.includes('token')
                        ? tokenState === 'present'
                            ? null
                            : tokenState === 'unknown'
                                ? 'token_unknown' as const
                                : 'token_missing' as const
                        : 'base_url_missing' as const;
                return {
                    scope: 'chat' as const,
                    ready: issue === null,
                    issue,
                    tokenState,
                    hasToken: tokenState === 'present',
                    aiProvider: 'openai',
                    baseURL: '',
                    chatModelName: 'gpt-test',
                    embeddingModelName: 'embed-test',
                };
            }),
            refreshAPITokenPresence: jest.fn(() => {
                if (tokenState === 'present' && setupIssue?.includes('token')) {
                    setupIssue = null;
                }
                return tokenState;
            }),
            completeAISetup: jest.fn(async () => {
                const result = options.setupResult ?? { ok: true as const };
                if (result.ok) setupIssue = null;
                return result;
            }),
        } : {}),
        onSettingsChanged: jest.fn((listener: () => void | Promise<void>) => {
            settingsChangeListeners.add(listener);
            return () => {
                settingsChangeListeners.delete(listener);
            };
        }),
        onChatContextWindowChanged: jest.fn((listener: ChatContextWindowListener) => {
            chatContextWindowListeners.add(listener);
            return () => {
                chatContextWindowListeners.delete(listener);
            };
        }),
        createChatService: jest.fn(() => ({
            streamLLM: mockStreamLLM,
            cancelPendingOperations: mockCancelPendingOperations,
            undoOperations: mockUndoOperations,
            undoOperationsRequest: mockUndoOperationsRequest,
            subscribeOperations: mockSubscribeOperations,
            refreshOperationsActionState: (state: unknown) => state,
            registerOperationsContextPersistence: () => {},
            dispose: mockDisposeChatService,
            resetContext: mockResetChatContext,
            getChatContextWindow: mockGetChatContextWindow,
            validatePageletHandoff: mockValidatePageletHandoff,
        })),
        openMemorySettings: jest.fn(),
        log: jest.fn(),
    };
    const leaf = { app, containerEl };
    const view = new LLMView(
        leaf as unknown as ConstructorParameters<typeof LLMView>[0],
        plugin as unknown as ConstructorParameters<typeof LLMView>[1],
    );
    createdViews.add(view);
    const emitWorkspaceEvent = (eventName: string, ...args: unknown[]) => {
        for (const handler of workspaceHandlers.get(eventName) ?? []) {
            handler(...args);
        }
    };
    const emitMemoryStatusChanged = async () => {
        await Promise.all(Array.from(memoryStatusListeners, (listener) => listener()));
    };
    const emitSettingsChanged = async () => {
        await Promise.all(Array.from(settingsChangeListeners, (listener) => listener()));
    };
    const emitChatContextWindowChanged = async (change: { routeKey: string }) => {
        await Promise.all(Array.from(chatContextWindowListeners, (listener) => listener(change)));
    };
    const getMemoryStatusListenerCount = () => memoryStatusListeners.size;
    const getSettingsChangeListenerCount = () => settingsChangeListeners.size;
    const setAISetupIssue = (value: string | null) => {
        setupIssue = value;
    };
    return {
        view,
        containerEl,
        app,
        plugin,
        editor,
        markdownLeaf,
        markdownFile,
        emitWorkspaceEvent,
        emitMemoryStatusChanged,
        emitSettingsChanged,
        emitChatContextWindowChanged,
        getMemoryStatusListenerCount,
        getSettingsChangeListenerCount,
        setAISetupIssue,
        setTokenState: (value: 'unknown' | 'present' | 'missing') => { tokenState = value; },
    };
}

function createImageTextSource(overrides: Partial<ComposerImageTextSource> = {}): ComposerImageTextSource {
    const text = overrides.text ?? 'INSIDE-SELECTION sentinel';
    const documentText = overrides.documentText ?? `OUTSIDE-SELECTION ${text} OUTSIDE-SELECTION`;
    const from = overrides.selection?.from ?? documentText.indexOf(text);
    return {
        kind: 'selection',
        path: 'notes/exact-source.md',
        displayName: 'exact-source',
        text,
        documentText,
        selection: { from, to: from + text.length },
        inputLineage: {
            schemaVersion: 1,
            completeness: 'complete',
            dependencies: [{ kind: 'vault', path: 'notes/exact-source.md', via: 'note' }],
        },
        ...overrides,
    };
}

function openAIImageConnection(): ImageGenerationConnection {
    return { mode: 'inherit-chat', baseURL: 'https://api.openai.com/v1',
        synchronousEndpoint: 'https://api.openai.com/v1/images/generations', asynchronousEndpoint: '', tasksEndpoint: '',
        credentialSlot: 'pa-openai-test', revision: 1, credentialRevision: 1,
        connectionId: 'openai-personal', providerId: 'openai', adapter: 'openai-image',
        model: 'gpt-image-2.5-flare', sourceImageModel: 'gpt-image-1' };
}

describe('Context Used formatter governed Memory identity', () => {
    it('preserves exact claim ids through normalization and keeps distinct claims separate when merging', () => {
        const normalized = normalizeContextUsedItems([{
            category: 'memory',
            label: 'Saved understanding',
            statusOnly: true,
            memoryClaimId: 'claim-exact-1',
            memoryEffect: 'future_answers',
            memorySource: 'notes',
            memoryScope: 'current_vault',
            sources: [{ path: 'private/governed-source.md' }],
        }]);

        expect(normalized).toEqual([expect.objectContaining({
            memoryClaimId: 'claim-exact-1',
            memoryEffect: 'future_answers',
            memorySource: 'notes',
            memoryScope: 'current_vault',
            sources: undefined,
        })]);

        const merged = mergeContextUsedItems(normalized, [{
            category: 'memory',
            label: 'Saved understanding',
            statusOnly: true,
            memoryClaimId: 'claim-exact-2',
            memoryEffect: 'collaboration_default',
        }]);

        expect(merged.map((item) => item.memoryClaimId)).toEqual([
            'claim-exact-1',
            'claim-exact-2',
        ]);
    });
});

describe('LLMView turn lifecycle', () => {
    let streamCalls: StreamCall[];
    let animationFrames: AnimationFrameCall[];
    let nextAnimationFrameId: number;

    function runAnimationFrames(includeCancelled = false) {
        const frames = [...animationFrames];
        animationFrames = [];
        for (const frame of frames) {
            if (!includeCancelled && frame.cancelled) continue;
            frame.callback(frame.id);
        }
    }

    async function yieldToRestoreScheduler() {
        runAnimationFrames();
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        await flushPromises();
        runAnimationFrames();
     }

    async function runOneRestoreBoundary() {
        for (let index = 0; index < 10 && animationFrames.length === 0; index++) {
            await flushPromises();
        }
        expect(animationFrames.length).toBeGreaterThan(0);
        runAnimationFrames();
        await flushPromises();
    }

    function siblingView(first: ReturnType<typeof createView>) {
        const containerEl = new MockElement('div');
        const view = new LLMView({ app: first.app, containerEl } as unknown as ConstructorParameters<typeof LLMView>[0],
            first.plugin as unknown as ConstructorParameters<typeof LLMView>[1]);
        createdViews.add(view);
        return { view, containerEl };
    }

    beforeEach(() => {
        imageTaskMountMock.mounts.length = 0;
        streamCalls = [];
        animationFrames = [];
        nextAnimationFrameId = 1;
        mockStreamLLM.mockReset();
        mockOperationsListeners.clear();
        mockCancelPendingOperations.mockReset();
        mockUndoOperations.mockReset();
        mockUndoOperationsRequest.mockReset();
        mockUndoOperationsRequest.mockResolvedValue([]);
        mockDisposeChatService.mockReset();
        mockResetChatContext.mockReset();
        mockGetChatContextWindow.mockReset().mockImplementation(() => ({
            routeKey: 'openai:gpt-test',
            contextWindowTokens: 200_000,
            windowSource: 'default',
        }));
        mockValidatePageletHandoff.mockReset().mockResolvedValue(true);
        mockShareCardModalConstructor.mockClear();
        mockShareCardModalOpen.mockClear();
        mockUndoOperations.mockResolvedValue([]);
        (MarkdownRenderer.render as unknown as jest.Mock<(app: unknown, markdown: string, el: MockElement) => void | Promise<void>>).mockClear();
        (MarkdownRenderer.render as unknown as jest.Mock<(app: unknown, markdown: string, el: MockElement) => void | Promise<void>>).mockImplementation((_app: unknown, markdown: string, el: MockElement) => {
            el.setText(markdown);
        });
        mockStreamLLM.mockImplementation((prompt, onChunk, signal, chatHistory, options = {}) => {
            return new Promise<void>((resolve, reject) => {
                streamCalls.push({ prompt, onChunk, signal, chatHistory, options, resolve, reject });
            });
        });

        Object.defineProperty(globalThis, 'window', {
            configurable: true,
            value: {
                requestAnimationFrame: jest.fn((callback: FrameRequestCallback) => {
                    const id = nextAnimationFrameId;
                    nextAnimationFrameId += 1;
                    animationFrames.push({ id, callback, cancelled: false });
                    return id;
                }),
                cancelAnimationFrame: jest.fn((id: number) => {
                    const frame = animationFrames.find((candidate) => candidate.id === id);
                    if (frame) frame.cancelled = true;
                }),
            },
        });
        Object.defineProperty(globalThis, 'document', {
            configurable: true,
            value: withMockDomHelpers({}),
        });
        Object.defineProperty(globalThis, 'navigator', {
            configurable: true,
            value: {
                clipboard: {
                    writeText: jest.fn(async () => undefined),
                },
            },
        });
        Object.defineProperty(globalThis, 'ResizeObserver', {
            configurable: true,
            value: undefined,
        });
        Object.defineProperty(globalThis, 'MutationObserver', {
            configurable: true,
            value: undefined,
        });
    });

    it('uses the custom subagent icon for the chat view', () => {
        const { view } = createView();

        expect(view.getIcon()).toBe(PA_CHAT_SUBAGENT_ICON);
    });

    it('selects the current conversation source from the composer without starting a request', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'scope-conversation' });
        const { view, containerEl } = createView({ chatHistoryManager: manager, panelWidth: 310 });
        await view.onOpen();
        const trigger = getButtonByClass(containerEl, 'pa-chat-source-scope-button');
        const menu = getElementByClass(containerEl, 'pa-chat-source-scope-menu');
        expect(trigger.getAttribute('type')).toBe('button');
        expect(trigger.getAttribute('aria-expanded')).toBe('false');
        expect(trigger.getAttribute('aria-controls')).toBe(menu.id);
        expect(trigger.getAttribute('aria-label')).toContain('Combined mode');
        expect(trigger.getAttribute('title')).toContain('Use my notes and web sources as needed');
        trigger.click();
        expect(menu.hidden).toBe(false);
        const options = getElementsByClass(menu, 'pa-chat-source-scope-option');
        expect(options.map(option => option.getAttribute('data-source-scope'))).toEqual(['notes', 'web', 'combined']);
        expect(options.map(option => option.getAttribute('aria-checked'))).toEqual(['false', 'false', 'true']);
        expect(allText(options[1])).toContain('Use web sources');
        expect(mockStreamLLM).not.toHaveBeenCalled();
        options[1].click();
        expect(menu.hidden).toBe(true);
        expect(trigger.getAttribute('aria-label')).toContain('Web sources');
        expect(options.map(option => option.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false']);
        expect(mockStreamLLM).not.toHaveBeenCalled();
        getTextArea(containerEl).value = 'What changed?';
        getElementByClass(containerEl, 'send-button-visible').click();
        await flushPromises();
        expect(streamCalls[0].options.runSourceSelection?.scope).toBe('web');
        streamCalls[0].resolve();
        await flushPromises();
    });

    it('supports keyboard selection, Escape focus, outside dismissal and the other composer menus', async () => {
        const documentListeners = new Map<string, (event: { target: MockElement }) => void>();
        const documentLike = { activeElement: null as MockElement | null,
            addEventListener: jest.fn((event: string, listener: (event: { target: MockElement }) => void) => {
                documentListeners.set(event, listener);
            }),
            removeEventListener: jest.fn((event: string) => { documentListeners.delete(event); }) };
        Object.defineProperty(globalThis, 'document', { configurable: true, value: withMockDomHelpers(documentLike) });
        const { view, containerEl, emitSettingsChanged } = createView();
        await view.onOpen();
        const trigger = getButtonByClass(containerEl, 'pa-chat-source-scope-button');
        const menu = getElementByClass(containerEl, 'pa-chat-source-scope-menu');
        const options = getElementsByClass(menu, 'pa-chat-source-scope-option');
        const key = (target: MockElement, value: string) => {
            const event = { key: value, preventDefault: jest.fn() };
            target.dispatchEvent('keydown', event);
            return event;
        };
        const enter = key(trigger, 'Enter');
        expect(enter.preventDefault).not.toHaveBeenCalled();
        trigger.click(); // Native button activation follows the key event.
        expect(menu.hidden).toBe(false);
        expect(documentLike.activeElement).toBe(options[2]);
        key(options[2], 'ArrowUp');
        expect(documentLike.activeElement).toBe(options[1]);
        const confirm = key(options[1], 'Enter');
        expect(confirm.preventDefault).not.toHaveBeenCalled();
        options[1].click();
        expect(trigger.getAttribute('data-source-scope')).toBe('web');
        expect(documentLike.activeElement).toBe(trigger);
        const space = key(trigger, ' ');
        expect(space.preventDefault).not.toHaveBeenCalled();
        trigger.click();
        expect(menu.hidden).toBe(false);
        key(options[1], 'Escape');
        expect(menu.hidden).toBe(true);
        expect(documentLike.activeElement).toBe(trigger);
        trigger.click();
        documentListeners.get('click')?.({ target: new MockElement('div') });
        expect(menu.hidden).toBe(true);
        trigger.click();
        getButtonByClass(containerEl, 'pa-chat-more-button').click();
        expect(menu.hidden).toBe(true);
        expect(getElementByClass(containerEl, 'pa-chat-composer-menu').hidden).toBe(false);
        trigger.click();
        expect(getElementByClass(containerEl, 'pa-chat-composer-menu').hidden).toBe(true);
        expect(mockStreamLLM).not.toHaveBeenCalled();
        await view.onClose();
        expect(documentListeners.has('pointerdown')).toBe(false);
        expect(documentListeners.has('click')).toBe(false);
    });

    it('keeps the scope entry available in a narrow composer and explains it on touch hold', async () => {
        const { view, containerEl } = createView({ panelWidth: 250 });
        await view.onOpen();
        const trigger = getButtonByClass(containerEl, 'pa-chat-source-scope-button');
        jest.useFakeTimers({ doNotFake: ['setImmediate'] });
        try {
            trigger.dispatchEvent('touchstart');
            jest.advanceTimersByTime(549);
            expect(getElementByClass(containerEl, 'pa-chat-composer-hint').hidden).toBe(true);
            jest.advanceTimersByTime(1);
            expect(getElementByClass(containerEl, 'pa-chat-composer-hint').hidden).toBe(false);
            trigger.dispatchEvent('touchend');
            expect(allText(getElementByClass(containerEl, 'pa-chat-composer-hint')))
                .toContain('Combined mode: Use my notes and web sources as needed');
            trigger.click();
            expect(getElementByClass(containerEl, 'pa-chat-source-scope-menu').hidden).toBe(false);
            expect(mockStreamLLM).not.toHaveBeenCalled();
        } finally {
            jest.useRealTimers();
        }
    });

    it.each([
        { input: 'touchend', closeView: false },
        { input: 'touchcancel', closeView: false },
        { input: 'view close', closeView: true },
    ] as const)('cancels a source-scope touch hold on %s without provider work', async ({ input, closeView }) => {
        const { view, containerEl } = createView({ panelWidth: 250 });
        await view.onOpen();
        const trigger = getButtonByClass(containerEl, 'pa-chat-source-scope-button');

        jest.useFakeTimers({ doNotFake: ['setImmediate'] });
        const setTimeoutSpy = jest.spyOn(globalThis, 'setTimeout');
        const clearTimeoutSpy = jest.spyOn(globalThis, 'clearTimeout');
        try {
            trigger.dispatchEvent('touchstart');
            const longPressCallIndex = setTimeoutSpy.mock.calls
                .findIndex(([, delay]) => delay === 550);
            expect(longPressCallIndex).toBeGreaterThanOrEqual(0);
            const longPressHandle = setTimeoutSpy.mock.results[longPressCallIndex]?.value as
                | ReturnType<typeof globalThis.setTimeout>
                | undefined;
            expect(longPressHandle).toBeDefined();

            if (closeView) {
                await view.onClose();
            } else {
                trigger.dispatchEvent(input);
            }
            expect(clearTimeoutSpy).toHaveBeenCalledWith(longPressHandle);

            jest.advanceTimersByTime(550);
            expect(getElementByClass(containerEl, 'pa-chat-composer-hint').hidden).toBe(true);
            expect(mockStreamLLM).not.toHaveBeenCalled();
        } finally {
            jest.restoreAllMocks();
            jest.useRealTimers();
        }
    });

    it('keeps a running request fixed while a failed choice can be retried for the next request', async () => {
        const documentLike = { activeElement: null as MockElement | null,
            addEventListener: jest.fn(), removeEventListener: jest.fn() };
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'scope-failure' });
        const { view, containerEl } = createView({ chatHistoryManager: manager });
        await view.onOpen();
        view.prefillComposer('first question');
        getButtonByClass(containerEl, 'send-button-visible').click();
        for (let i = 0; i < 10 && streamCalls.length === 0; i++) await flushPromises();
        expect(streamCalls).toHaveLength(1);
        expect(streamCalls[0].options.runSourceSelection?.scope).toBe('combined');
        expect(await manager.findConversation('scope-failure')).not.toBeNull();
        Object.defineProperty(globalThis, 'document', { configurable: true, value: withMockDomHelpers(documentLike) });
        jest.spyOn(store, 'updateConversationSourceSelection').mockRejectedValueOnce(new Error('disk unavailable'));
        getButtonByClass(containerEl, 'pa-chat-source-scope-button').click();
        const menu = getElementByClass(containerEl, 'pa-chat-source-scope-menu');
        getElementsByClass(menu, 'pa-chat-source-scope-option')[1].click();
        expect(streamCalls).toHaveLength(1);
        expect(streamCalls[0].signal?.aborted).toBe(false);
        expect(allText(getElementByClass(containerEl, 'pa-chat-composer-hint'))).toContain('Next message uses: Web sources.');
        for (let i = 0; i < 5; i++) await flushPromises();
        const retry = getButtonByClass(menu, 'pa-chat-source-scope-retry');
        expect(retry.hidden).toBe(false);
        expect(allText(getElementByClass(containerEl, 'pa-chat-composer-hint'))).toContain("Couldn't save");
        const trigger = getButtonByClass(containerEl, 'pa-chat-source-scope-button');
        trigger.click();
        retry.focus();
        retry.dispatchEvent('keydown', { key: 'Escape', preventDefault: jest.fn() });
        expect(menu.hidden).toBe(true);
        expect(documentLike.activeElement).toBe(trigger);
        trigger.click();
        retry.focus();
        retry.dispatchEvent('keydown', { key: 'ArrowDown', preventDefault: jest.fn() });
        expect(documentLike.activeElement).toBe(getElementsByClass(menu, 'pa-chat-source-scope-option')[0]);
        Object.defineProperty(globalThis, 'document', { configurable: true, value: withMockDomHelpers({}) });
        retry.click();
        for (let i = 0; i < 5; i++) await flushPromises();
        expect(retry.hidden).toBe(true);
        expect((await manager.findConversation('scope-failure'))?.sourceSelection?.scope).toBe('web');
        expect(streamCalls[0].options.runSourceSelection?.scope).toBe('combined');
        streamCalls[0].resolve();
        for (let i = 0; i < 5; i++) await flushPromises();
        expect(view.chatHistory[0].content).toBe('first question');
        view.prefillComposer('second question');
        getButtonByClass(containerEl, 'send-button-visible').click();
        for (let i = 0; i < 10 && streamCalls.length < 2; i++) await flushPromises();
        expect(streamCalls[1].options.runSourceSelection?.scope).toBe('web');
        streamCalls[1].resolve();
        await flushPromises();
    });

    it('restores a conversation choice across views and returns to Combined mode for a new chat', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'scope-shared' });
        const first = createView({ chatHistoryManager: manager });
        await first.view.onOpen();
        const firstScope = getButtonByClass(first.containerEl, 'pa-chat-source-scope-button');
        firstScope.click();
        getElementsByClass(getElementByClass(first.containerEl, 'pa-chat-source-scope-menu'),
            'pa-chat-source-scope-option')[1].click();
        first.view.prefillComposer('shared question');
        getButtonByClass(first.containerEl, 'send-button-visible').click();
        for (let i = 0; i < 10 && streamCalls.length === 0; i++) await flushPromises();
        expect(streamCalls[0].options.runSourceSelection?.scope).toBe('web');
        streamCalls[0].resolve();
        for (let i = 0; i < 5; i++) await flushPromises();

        const second = createView({ chatHistoryManager: manager });
        await second.view.onOpen();
        const secondScope = getButtonByClass(second.containerEl, 'pa-chat-source-scope-button');
        expect(secondScope.getAttribute('aria-controls')).not.toBe(firstScope.getAttribute('aria-controls'));
        for (let i = 0; i < 10 && secondScope.getAttribute('data-source-scope') !== 'web'; i++) await flushPromises();
        expect(secondScope.getAttribute('data-source-scope')).toBe('web');
        firstScope.click();
        getElementsByClass(getElementByClass(first.containerEl, 'pa-chat-source-scope-menu'),
            'pa-chat-source-scope-option')[0].click();
        for (let i = 0; i < 5; i++) await flushPromises();
        expect(secondScope.getAttribute('data-source-scope')).toBe('notes');
        expect(firstScope.getAttribute('data-source-scope')).toBe('notes');

        getButtonByClass(second.containerEl, 'pa-chat-more-button').click();
        getButtonByText(getElementByClass(second.containerEl, 'pa-chat-composer-menu'), 'New Chat').click();
        for (let i = 0; i < 5; i++) await flushPromises();
        expect(secondScope.getAttribute('data-source-scope')).toBe('combined');
        expect(firstScope.getAttribute('data-source-scope')).toBe('notes');
        await manager.setActiveConversationId('scope-shared');
        const reopened = createView({ chatHistoryManager: manager });
        await reopened.view.onOpen();
        const reopenedScope = getButtonByClass(reopened.containerEl, 'pa-chat-source-scope-button');
        for (let i = 0; i < 10 && reopenedScope.getAttribute('data-source-scope') !== 'notes'; i++) await flushPromises();
        expect(reopenedScope.getAttribute('data-source-scope')).toBe('notes');
        expect(mockStreamLLM).toHaveBeenCalledTimes(1);
    });

    it('shows the conservative scope explanation when an older conversation has no source choice', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'old-scope' });
        await manager.initialize();
        const conversation = await manager.startConversation('old question');
        const getConversation = store.getConversation.bind(store);
        jest.spyOn(store, 'getConversation').mockImplementation(async id => {
            const stored = await getConversation(id);
            return stored?.id === conversation.id ? { ...stored, sourceSelection: undefined } : stored;
        });
        const restoredManager = new ChatHistoryManager({ store, generateId: () => 'next-scope' });
        const { view, containerEl } = createView({ chatHistoryManager: restoredManager });
        await view.onOpen();
        for (let i = 0; i < 5; i++) await flushPromises();
        expect(getButtonByClass(containerEl, 'pa-chat-source-scope-button').getAttribute('data-source-scope'))
            .toBe('notes');
        expect(allText(getElementByClass(containerEl, 'pa-chat-composer-hint'))).toContain('older conversation');
        expect(mockStreamLLM).not.toHaveBeenCalled();
    });

    it('restores an unsent draft in a new view after normal close without sending or taking focus', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'draft-reopen-conversation' });
        await manager.initialize();
        await manager.startConversation('Earlier conversation');
        const first = createView({ chatHistoryManager: manager });
        // App's public local API is vault-scoped and stores serializable values.
        // Reopening shares this backend, never the previous view's draft/store.
        const localValues = new Map<string, string>();
        Object.assign(first.app, {
            loadLocalStorage: jest.fn((key: string): unknown | null => {
                const value = localValues.get(key);
                return value === undefined ? null : JSON.parse(value);
            }),
            saveLocalStorage: jest.fn((key: string, data: unknown | null): void => {
                if (data === null) localValues.delete(key);
                else localValues.set(key, JSON.stringify(data));
            }),
        });
        await first.view.onOpen();
        for (let index = 0; index < 5; index++) await flushPromises();
        const draftText = 'Keep this unsent thought after closing Chat.';
        getTextArea(first.containerEl).value = draftText;
        expect(getTextArea(first.containerEl).value).toBe(draftText);
        await first.view.onClose();
        createdViews.delete(first.view);

        const noteEditor = new MockElement('textarea');
        noteEditor.focus();
        const reopenedContainer = new MockElement('div');
        const reopenedView = new LLMView(
            { app: first.app, containerEl: reopenedContainer } as unknown as ConstructorParameters<typeof LLMView>[0],
            first.plugin as unknown as ConstructorParameters<typeof LLMView>[1],
        );
        createdViews.add(reopenedView);
        await reopenedView.onOpen();
        for (let index = 0; index < 5; index++) await flushPromises();

        expect(mockStreamLLM).not.toHaveBeenCalled();
        expect(document.activeElement).toBe(noteEditor);
        expect(getTextArea(reopenedContainer).value).toBe(draftText);
    });

    it('B-181 gives duplicated workspace routes independent unbound draft slots', async () => {
        const first = createView();
        await first.view.onOpen();
        for (let i = 0; i < 3; i++) await flushPromises();
        getTextArea(first.containerEl).value = 'First draft';
        await flushPromises();
        const route = first.view.getState();
        expect(route).toEqual({ slotId: expect.any(String), conversationId: null });
        const sibling = siblingView(first);
        await sibling.view.setState(route);
        await sibling.view.onOpen();
        for (let i = 0; i < 3; i++) await flushPromises();
        expect(getTextArea(sibling.containerEl).value).toBe('');
        expect(sibling.view.getState().slotId).not.toBe(route.slotId);
        getTextArea(sibling.containerEl).value = 'Second draft';
        await first.view.onClose();
        await sibling.view.onClose();
        const reopened = siblingView(first);
        await reopened.view.setState(route);
        await reopened.view.onOpen();
        for (let i = 0; i < 3; i++) await flushPromises();
        expect(getTextArea(reopened.containerEl).value).toBe('First draft');
        const other = siblingView(first);
        await other.view.onOpen();
        for (let i = 0; i < 3; i++) await flushPromises();
        expect(getTextArea(other.containerEl).value).toBe('Second draft');
        expect(mockStreamLLM).not.toHaveBeenCalled();
    });

    it.each(['identity', 'history'] as const)('B-181 reopens input edited during pending %s through the ordinary route-free entry', async phase => {
        const manager = new ChatHistoryManager({ store: new MemoryChatHistoryStore(), generateId: () => 'pending-conversation' });
        await manager.initialize();
        await manager.startConversation('Earlier conversation');
        let started!: () => void;
        const entered = new Promise<void>(resolve => { started = resolve; });
        let finish!: () => void;
        const gate = new Promise<void>(resolve => { finish = resolve; });
        if (phase === 'identity') {
            const original = manager.getActiveConversationId.bind(manager);
            jest.spyOn(manager, 'getActiveConversationId').mockImplementationOnce(async () => {
                started(); await gate; return original();
            });
        } else {
            const original = manager.getTurns.bind(manager);
            jest.spyOn(manager, 'getTurns').mockImplementationOnce(async id => {
                started(); await gate; return original(id);
            });
        }
        const first = createView({ chatHistoryManager: manager });
        const publishedRoutes: Record<string, unknown>[] = [];
        Object.assign(first.app.workspace, {
            requestSaveLayout: () => { publishedRoutes.push(first.view.getState()); },
        });
        await first.view.onOpen();
        await entered;
        if (phase === 'identity') expect(first.view.getState()).toEqual({});
        expect(first.app.loadLocalStorage(UI_RECOVERY_KEY)).toBeNull();
        getTextArea(first.containerEl).value = 'Input while history is loading';
        await first.view.onClose();
        const saved = first.app.loadLocalStorage(UI_RECOVERY_KEY) as { slots: Array<{
            slotId: string; conversationId: string | null; startupRoutePending?: true;
        }> };
        expect(saved.slots).toHaveLength(1);
        expect(saved.slots[0].conversationId).toBe(phase === 'identity' ? null : 'pending-conversation');
        expect(saved.slots[0].startupRoutePending).toBe(phase === 'identity' ? true : undefined);
        expect(publishedRoutes.at(-1)).toEqual({ slotId: saved.slots[0].slotId,
            conversationId: saved.slots[0].conversationId });
        finish();
        await flushPromises();
        expect(first.app.loadLocalStorage(UI_RECOVERY_KEY)).toEqual(saved);
        const reopened = siblingView(first);
        await reopened.view.onOpen();
        for (let i = 0; i < 5; i++) await flushPromises();
        expect(getTextArea(reopened.containerEl).value).toBe('Input while history is loading');
        expect(reopened.view.getState()).toEqual({ slotId: saved.slots[0].slotId, conversationId: 'pending-conversation' });
        expect((first.app.loadLocalStorage(UI_RECOVERY_KEY) as typeof saved).slots[0].startupRoutePending).toBeUndefined();
        expect(mockStreamLLM).not.toHaveBeenCalled();
        expect(await manager.getActiveConversationId()).toBe('pending-conversation');
    });

    it('B-181 keeps the persisted workspace route when pending identity migration cannot be saved', async () => {
        const manager = new ChatHistoryManager({ store: new MemoryChatHistoryStore(), generateId: () => 'migration-conversation' });
        await manager.initialize();
        await manager.startConversation('Earlier conversation');
        const first = createView({ chatHistoryManager: manager });
        const oldRoute = { slotId: 'pending-migration', conversationId: null };
        first.app.saveLocalStorage(UI_RECOVERY_KEY, { schemaVersion: 1, slots: [{
            ...oldRoute, startupRoutePending: true, savedAt: 1, reading: null,
            draft: { text: 'Do not lose this draft', images: [] },
        }] });
        const originalSave = first.app.saveLocalStorage.getMockImplementation()!;
        first.app.saveLocalStorage.mockImplementation(() => { throw new Error('disk unavailable'); });
        await first.view.onOpen();
        for (let i = 0; i < 4; i++) await flushPromises();
        expect(getTextArea(first.containerEl).value).toBe('Do not lose this draft');
        expect((first.view as unknown as { conversationPersistence: ConversationPersistence })
            .conversationPersistence.activeConversationId).toBe('migration-conversation');
        const publishedRoute = first.view.getState();
        expect(publishedRoute).toEqual(oldRoute);
        await first.view.onClose();

        const reopened = siblingView(first);
        const publishedRoutes: Record<string, unknown>[] = [];
        Object.assign(first.app.workspace, {
            requestSaveLayout: () => { publishedRoutes.push(reopened.view.getState()); },
        });
        await reopened.view.setState(publishedRoute);
        await reopened.view.onOpen();
        for (let i = 0; i < 4; i++) await flushPromises();
        expect(getTextArea(reopened.containerEl).value).toBe('Do not lose this draft');
        expect(reopened.view.getState()).toEqual(oldRoute);
        first.app.saveLocalStorage.mockImplementation(originalSave);
        await reopened.view.onClose();
        expect(publishedRoutes.at(-1)).toEqual({ ...oldRoute, conversationId: 'migration-conversation' });
        const saved = first.app.loadLocalStorage(UI_RECOVERY_KEY) as { slots: Array<Record<string, unknown>> };
        expect(saved.slots).toHaveLength(1);
        expect(saved.slots[0]).toMatchObject({ slotId: oldRoute.slotId, conversationId: 'migration-conversation' });
        expect(saved.slots[0].startupRoutePending).toBeUndefined();
        expect(mockStreamLLM).not.toHaveBeenCalled();
    });

    it('B-181 ignores missing-active cleanup after a send adopts another conversation', async () => {
        const manager = new ChatHistoryManager({ store: new MemoryChatHistoryStore(), generateId: () => 'new-conversation' });
        await manager.initialize();
        await manager.setActiveConversationId('missing-conversation');
        let started!: () => void;
        const entered = new Promise<void>(resolve => { started = resolve; });
        let finish!: () => void;
        const gate = new Promise<void>(resolve => { finish = resolve; });
        const getActiveId = manager.getActiveConversationId.bind(manager);
        jest.spyOn(manager, 'getActiveConversationId')
            .mockImplementationOnce(getActiveId)
            .mockImplementationOnce(async () => {
                const missingId = await getActiveId();
                started(); await gate; return missingId;
            });
        const first = createView({ chatHistoryManager: manager });
        await first.view.onOpen();
        await entered;
        getTextArea(first.containerEl).value = 'Start a new conversation';
        getElementByClass(first.containerEl, 'send-button-visible').click();
        await waitForStreamCallCount(streamCalls, 1);
        streamCalls[0].resolve();
        await waitForTurnCompletion(first.view);
        expect(await manager.getActiveConversationId()).toBe('new-conversation');
        getTextArea(first.containerEl).value = 'Keep the next draft with the new conversation';
        await flushPromises();
        finish();
        await flushPromises();
        expect(await manager.getActiveConversationId()).toBe('new-conversation');
        await first.view.onClose();
        const saved = first.app.loadLocalStorage(UI_RECOVERY_KEY) as { slots: Array<{
            conversationId: string | null; draft: { text: string };
        }> };
        expect(saved.slots).toHaveLength(1);
        expect(saved.slots[0].conversationId).toBe('new-conversation');
        expect(saved.slots[0].draft.text).toBe('Keep the next draft with the new conversation');
        const reopened = siblingView(first);
        await reopened.view.onOpen();
        for (let i = 0; i < 4; i++) await flushPromises();
        expect(getTextArea(reopened.containerEl).value).toBe('Keep the next draft with the new conversation');
        expect(mockStreamLLM).toHaveBeenCalledTimes(1);
    });

    it.each(['type-clear', 'route', 'delete', 'close'] as const)(
        'B-181 discards late attachment recovery after %s', async action => {
            const store = new MemoryChatHistoryStore();
            const manager = new ChatHistoryManager({ store, generateId: () => 'late-recovery' });
            await manager.initialize();
            await manager.startConversation('saved');
            const first = createView({ chatHistoryManager: manager });
            first.app.saveLocalStorage(UI_RECOVERY_KEY, { schemaVersion: 1, slots: [{
                slotId: 'pending-ref', conversationId: 'late-recovery', savedAt: 1, reading: null,
                draft: { text: 'Old text', images: [{ label: 'Old image', image: {
                    ref: { assetId: 'image_old', contentHash: 'a'.repeat(64) }, ordinal: 1, label: 'Old image',
                } }] },
            }] });
            let complete!: (value: { isCurrent: () => boolean }) => void;
            const verify = jest.fn(() => new Promise<{ isCurrent: () => boolean }>(resolve => { complete = resolve; }));
            Object.assign(first.plugin, { imageAssetService: { verify } });
            await first.view.onOpen();
            for (let i = 0; i < 5 && !complete; i++) await flushPromises();
            expect(verify).toHaveBeenCalledTimes(1);
            if (action === 'type-clear') {
                getTextArea(first.containerEl).value = 'new intent';
                getTextArea(first.containerEl).value = '';
            } else if (action === 'route') {
                await first.view.setState({ slotId: 'another-route', conversationId: null });
            } else if (action === 'delete') {
                await manager.deleteConversation('late-recovery');
            } else await first.view.onClose();
            complete({ isCurrent: () => true });
            for (let i = 0; i < 3; i++) await flushPromises();
            expect(getTextArea(first.containerEl).value).toBe('');
            expect(allText(first.containerEl)).not.toContain('Old image');
            expect(mockStreamLLM).not.toHaveBeenCalled();
            if (action === 'delete') expect(first.app.loadLocalStorage(UI_RECOVERY_KEY)).toBeNull();
        },
    );

    it.each(['source', 'writing-parent'] as const)('B-181 keeps an unavailable %s visible and unsendable until explicitly removed', async kind => {
        const manager = new ChatHistoryManager({ store: new MemoryChatHistoryStore(), generateId: () => 'intent-recovery' });
        await manager.initialize();
        await manager.startConversation('saved');
        const first = createView({ chatHistoryManager: manager });
        first.app.saveLocalStorage(UI_RECOVERY_KEY, { schemaVersion: 1, slots: [{
            slotId: 'intent-slot', conversationId: 'intent-recovery', savedAt: 1, reading: null,
            draft: { text: 'Keep my request', images: [], ...(kind === 'source' ? { imageIntent: {
                referenceImageRefs: [], preparedPrompt: 'previously prepared', reusePreparedPrompt: true,
                recoverySourceLabel: 'Private note',
            } } : { writingIntent: true, writingParentId: 'missing-parent' }) },
        }] });
        const get = jest.fn(async (_id: string) => undefined);
        Object.assign(first.plugin, { writingVersions: { get } });
        await first.view.onOpen();
        for (let i = 0; i < 4; i++) await flushPromises();
        expect(getTextArea(first.containerEl).value).toBe('Keep my request');
        expect(getButtonByText(first.containerEl, 'Ask').disabled).toBe(true);
        expect(allText(first.containerEl)).toContain('again');
        if (kind === 'source') getButtonByClass(first.containerEl, 'pa-chat-create-image-remove-source').click();
        else {
            expect(get).toHaveBeenCalledWith('missing-parent');
            const intent = getElementByClass(first.containerEl, 'pa-chat-writing-intent');
            intent.querySelector('button')!.click();
        }
        expect(getButtonByText(first.containerEl, 'Ask').disabled).toBe(false);
        expect(mockStreamLLM).not.toHaveBeenCalled();
        expect(first.plugin.prepareFeaturedImagePrompt).not.toHaveBeenCalled();
    });

    it('B-181 keeps the last committed input when closed during IME composition', async () => {
        const first = createView();
        await first.view.onOpen();
        const area = getTextArea(first.containerEl);
        area.value = 'Committed';
        await flushPromises();
        area.dispatchEvent('compositionstart');
        area.value = 'Committed + 未完成';
        await flushPromises();
        expect(area.value).toBe('Committed + 未完成');
        await first.view.onClose();
        const reopened = siblingView(first);
        await reopened.view.onOpen();
        for (let i = 0; i < 3; i++) await flushPromises();
        expect(getTextArea(reopened.containerEl).value).toBe('Committed');
        expect(mockStreamLLM).not.toHaveBeenCalled();
    });

    it('B-181 restores Pagelet context as removable reselection state without replaying its body', async () => {
        // Two slots can be saved in one millisecond during a handoff/close.
        const clock = jest.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
        try {
            const manager = new ChatHistoryManager({ store: new MemoryChatHistoryStore(), generateId: () => 'pagelet-recovery' });
            const first = createView({ chatHistoryManager: manager });
            await first.view.onOpen();
            const context = createPageletHandoffContext();
            expect(await first.view.preparePageletHandoff(context)).toEqual({ status: 'prepared' });
            await first.view.onClose();
            const serialized = JSON.stringify(first.app.loadLocalStorage(UI_RECOVERY_KEY));
            expect(serialized).toContain('pageletReselectionRequired');
            expect(serialized).not.toContain(context.body);
            expect(serialized).not.toContain(context.anchor.path);
            const reopened = siblingView(first);
            await reopened.view.onOpen();
            for (let i = 0; i < 4; i++) await flushPromises();
            const attachment = getElementByClass(reopened.containerEl, 'pa-chat-pagelet-attachment');
            expect(attachment.hidden).toBe(false);
            expect(allText(attachment)).toContain('again');
            expect(getButtonByText(reopened.containerEl, 'Ask').disabled).toBe(true);
            expect(mockStreamLLM).not.toHaveBeenCalled();
            getButtonByClass(attachment, 'pa-chat-pagelet-attachment__remove').click();
            expect(getButtonByText(reopened.containerEl, 'Ask').disabled).toBe(false);
            await reopened.view.onClose();
            const twice = siblingView(first);
            await twice.view.onOpen();
            for (let i = 0; i < 4; i++) await flushPromises();
            expect(getElementByClass(twice.containerEl, 'pa-chat-pagelet-attachment').hidden).toBe(true);
            expect(getButtonByText(twice.containerEl, 'Ask').disabled).toBe(false);
            expect(mockStreamLLM).not.toHaveBeenCalled();
        } finally { clock.mockRestore(); }
    });

    it('B-181 restores the task Details reading anchor after delayed history and ignores background ticks', async () => {
        Object.assign(window, { setTimeout, clearTimeout, performance });
        Object.assign(document, { defaultView: window });
        const { manager, messages } = createRestoredConversationFixture(1, 'reading');
        messages[0].hostProvenance = { version: 1, messageId: 'reading-user', kind: 'ordinary_user_statement' };
        messages[1].hostProvenance = { version: 1, messageId: 'reading-assistant', kind: 'ai_draft' };
        const task = { schemaVersion: 1, taskId: 'reading_task', operationId: 'reading_operation',
            conversationId: 'conv_reading', stableMessageId: 'reading-user', revision: 1,
            createdAt: '2026-10-20T00:00:00.000Z', updatedAt: '2026-10-20T00:00:00.000Z',
            request: { userPrompt: 'draw', submittedPrompt: 'draw', operation: 'generate', model: 'wan2.7-image', count: 1, inputRefs: [] },
            connection: { mode: 'inherit-chat', endpointIdentity: 'https://example.invalid', credentialSlot: 'chat', revision: 0 },
            state: 'running', outputs: [] } as ImageGenerationTask;
        const first = createView({ chatHistoryManager: manager });
        let notify!: (updated: ImageGenerationTask) => void;
        Object.assign(first.plugin, { imageGenerationService: { list: async () => [task],
            subscribe: (callback: typeof notify) => { notify = callback; return () => undefined; } } });
        await first.view.onOpen();
        for (let i = 0; i < 6; i++) await yieldToRestoreScheduler();
        const rect = (top: number, height: number): MockRect => ({ top, bottom: top + height, left: 0, right: 600, width: 600, height });
        const layout = (view: LLMView, container: MockElement) => {
            const port = getResponseDiv(view);
            port.clientHeight = 200; port.scrollHeight = 2000;
            port.getBoundingClientRect = () => rect(0, 200);
            for (const content of getElementsByClass(container, 'message-content')) {
                content.getBoundingClientRect = () => rect(-500, 50);
                expect(content.parentElement?.getAttribute('data-pa-reading-id')).toBeNull();
            }
            const mount = imageTaskMount(task.taskId);
            (mount.container as unknown as MockElement).getBoundingClientRect = () => rect(500 - port.scrollTop, 400);
            return { port, mount };
        };
        const original = layout(first.view, first.containerEl);
        original.mount.props.store.getState().setTaskDetailsOpen(task.taskId, true);
        original.port.scrollTop = 520;
        original.port.dispatchEvent('wheel');
        original.port.dispatchEvent('scroll');
        await first.view.onClose();
        const saved = first.app.loadLocalStorage(UI_RECOVERY_KEY) as { slots: Array<{ reading: unknown }> };
        expect(saved.slots[0].reading).toEqual({ anchorId: 'task:reading_task', offset: -20, fallbackTop: 520,
            disclosures: ['task:reading_task'] });

        const reopened = siblingView(first);
        await reopened.view.onOpen();
        for (let i = 0; i < 6; i++) await flushPromises();
        const restored = layout(reopened.view, reopened.containerEl);
        expect(restored.mount.props.store.getState().taskDetailsOpen[task.taskId]).toBe(true);
        // The old auto-follow frame must not win over semantic reading restoration.
        for (let i = 0; i < 4; i++) { runAnimationFrames(); await flushPromises(); }
        expect(restored.port.scrollTop).toBe(520);
        const writes = first.app.saveLocalStorage.mock.calls.length;
        notify({ ...task, revision: 2 });
        await new Promise(resolve => setTimeout(resolve, 270));
        expect(first.app.saveLocalStorage).toHaveBeenCalledTimes(writes);
        expect(mockStreamLLM).not.toHaveBeenCalled();
    });

    it('ignores a source-choice save failure that arrives after the view closes', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'scope-late-save' });
        await manager.initialize();
        await manager.startConversation('saved question');
        const { view, containerEl } = createView({ chatHistoryManager: manager });
        await view.onOpen();
        for (let i = 0; i < 5; i++) await flushPromises();
        let rejectSave: ((error: Error) => void) | undefined;
        jest.spyOn(store, 'updateConversationSourceSelection').mockImplementationOnce(() =>
            new Promise((_, reject) => { rejectSave = reject; }));
        getButtonByClass(containerEl, 'pa-chat-source-scope-button').click();
        getElementsByClass(getElementByClass(containerEl, 'pa-chat-source-scope-menu'),
            'pa-chat-source-scope-option')[1].click();
        const hint = getElementByClass(containerEl, 'pa-chat-composer-hint');
        expect(allText(hint)).toContain('Earlier note');
        for (let i = 0; i < 5 && !rejectSave; i++) await flushPromises();
        if (!rejectSave) throw new Error('save did not start');
        await view.onClose();
        rejectSave(new Error('late disk failure'));
        for (let i = 0; i < 3; i++) await flushPromises();
        expect(allText(hint)).not.toContain("Couldn't save");
        expect(mockStreamLLM).not.toHaveBeenCalled();
    });

    it('keeps the Debug entry independent from send, cancellation and draft state', async () => {
        const { view, plugin, containerEl, emitSettingsChanged } = createView();
        const openAgentDebug = jest.fn();
        Object.assign(plugin, { openAgentDebug });
        await view.onOpen();
        const debug = getElementByClass(containerEl, 'pa-chat-debug-button');
        expect(debug.hidden).toBe(true);
        // Higher specificity than `.llm-buttons button.pa-chat-icon-button` is required:
        // a bare `[hidden]` rule still leaves the flex button visible in Obsidian.
        const css = readFileSync('src/custom.pcss', 'utf8');
        expect(getCssRuleBlock(css, '.pa-chat-view .pa-chat-debug-button[hidden]')).toContain('display: none');
        plugin.settings.debug = true;
        await emitSettingsChanged();
        expect(debug.hidden).toBe(false);
        getTextArea(containerEl).value = 'keep this draft';
        debug.click();
        expect(openAgentDebug).toHaveBeenCalledTimes(1);
        expect(mockStreamLLM).not.toHaveBeenCalled();
        expect(getTextArea(containerEl).value).toBe('keep this draft');
        getElementByClass(containerEl, 'send-button-visible').click();
        await flushPromises();
        debug.click();
        expect(debug.disabled).toBe(false);
        expect(streamCalls[0].signal?.aborted).toBe(false);
        plugin.settings.debug = false;
        await emitSettingsChanged();
        expect(debug.hidden).toBe(true);
        streamCalls[0].resolve();
        await flushPromises();
    });

    it('reports only the first valid nonempty assistant DOM commit, not a provider delta', async () => {
        const { view, plugin, containerEl } = createView();
        const recordAgentDebugTextCommitted = jest.fn();
        Object.assign(plugin, { recordAgentDebugTextCommitted });
        plugin.settings.debug = true;
        await view.onOpen();
        getTextArea(containerEl).value = 'show evidence';
        getElementByClass(containerEl, 'send-button-visible').click();
        await flushPromises();
        const call = streamCalls[0];
        emitCanonical(call, canonicalEvent({ type: 'agent_start', runId: 'debug-render-run' }));
        let finishRender: (() => void) | undefined;
        (MarkdownRenderer.render as unknown as jest.Mock<(app: unknown, markdown: string, el: MockElement) => void | Promise<void>>)
            .mockImplementation((_app, markdown, el) => new Promise<void>(resolve => {
                finishRender = () => { el.setText(markdown); resolve(); };
            }));
        const message = assistantMessage('debug-answer', []);
        emitCanonical(call, canonicalEvent({ type: 'message_start', runId: 'debug-render-run', message }));
        emitCanonical(call, canonicalEvent({ type: 'message_update', runId: 'debug-render-run', messageId: message.id,
            update: { kind: 'text_delta', text: 'Visible answer' } }));
        expect(recordAgentDebugTextCommitted).not.toHaveBeenCalled();
        finishRender?.();
        await flushPromises();
        expect(recordAgentDebugTextCommitted).toHaveBeenCalledWith('debug-render-run');
        expect(recordAgentDebugTextCommitted).toHaveBeenCalledTimes(1);
        (MarkdownRenderer.render as unknown as jest.Mock<(app: unknown, markdown: string, el: MockElement) => void | Promise<void>>)
            .mockImplementation((_app, markdown, el) => { el.setText(markdown); });
        call.resolve();
        await flushPromises();
        expect(recordAgentDebugTextCommitted).toHaveBeenCalledTimes(1);
    });

    it('keeps ordinary questions outside the writing lifecycle even when native writing is available', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'ordinary-conversation' });
        const versions = new WritingVersionService(store);
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        const target = getChatNotificationTarget(plugin);
        Object.assign(plugin, { writingVersions: versions, writingOutputProtocol: 'native',
            prepareWritingStyleForScene: jest.fn() });
        await view.onOpen();

        view.prefillComposer('我们先讨论一下安排');
        getElementByClass(containerEl, 'send-button-visible').click();
        await flushPromises();

        expect(streamCalls[0].options.writingOutputProtocol).toBeUndefined();
        expect(streamCalls[0].options.writingRequest).toBeUndefined();
        expect(streamCalls[0].options.writingContextHost).toBeUndefined();
        streamCalls[0].onChunk('可以，我们先梳理目标。');
        streamCalls[0].resolve();
        await flushPromises();
        expect(await versions.list('ordinary-conversation')).toEqual([]);
    });

    it('captures the old scope with the stable message before persistence waits, then uses the new scope next time', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'scope-conversation' });
        const { view, containerEl } = createView({ chatHistoryManager: manager });
        await view.onOpen();
        const persistence = (view as unknown as { conversationPersistence: ConversationPersistence }).conversationPersistence;
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        const persist = persistence.persistRunningTurn.bind(persistence);
        jest.spyOn(persistence, 'persistRunningTurn').mockImplementationOnce(async (...args) => {
            await gate;
            return persist(...args);
        });
        view.prefillComposer('first question');
        getElementByClass(containerEl, 'send-button-visible').click();
        await flushPromises();
        expect(streamCalls).toHaveLength(0);
        await persistence.selectSourceScope('web');
        release();
        await flushPromises();
        const first = streamCalls[0];
        expect(first.options.runSourceSelection).toMatchObject({
            schemaVersion: 1, scope: 'combined', userMessageId: expect.any(String),
        });
        expect(first.options.runSourceSelection).not.toHaveProperty('persistedSelectionRevision');
        const firstChoice = first.options.runSourceSelection;
        first.resolve();
        await waitForTurnCompletion(view);
        view.prefillComposer('second question');
        getElementByClass(containerEl, 'send-button-visible').click();
        await flushPromises();
        expect(streamCalls[1].options.runSourceSelection).toMatchObject({ scope: 'web' });
        expect(first.options.runSourceSelection).toBe(firstChoice);
        expect(first.options.runSourceSelection?.scope).toBe('combined');
        streamCalls[1].resolve();
        await waitForTurnCompletion(view);
        await view.onClose();
    });

    it('persists the exact typed-token user request while sending the stripped working request', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'raw-user-conversation' });
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        Object.assign(plugin, { writingVersions: {} });
        await view.onOpen();
        const rawPrompt = '@Writing RAW_USER_SENTINEL';
        view.prefillComposer(rawPrompt);
        getElementByClass(containerEl, 'send-button-visible').click();
        await waitForStreamCallCount(streamCalls, 1);

        expect(streamCalls[0].prompt).toBe('RAW_USER_SENTINEL');
        expect(streamCalls[0].options.userText).toBe(rawPrompt);
        streamCalls[0].resolve();
        await flushPromises();

        const turns = await store.getTurns('raw-user-conversation');
        expect(turns).toHaveLength(1);
        expect(turns[0].user.content).toBe(rawPrompt);
        expect(turns[0].user.hostProvenance?.messageId)
            .toBe(streamCalls[0].options.commandInvocation?.stableMessageId);
    });

    it('passes native candidates for writing prompts and persists the host-selected parent and semantic scene', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'native-conversation' });
        const versions = new WritingVersionService(store);
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        const prepare = jest.fn<import('../src/chat/writing-style-service').WritingStyleService['prepare']>(async () => ({ context: '', revisionIds: [], isCurrent: () => true }));
        Object.assign(plugin, { writingVersions: versions, writingOutputProtocol: 'native', prepareWritingStyleForScene: prepare });
        const append = store.appendTurnAndUpdateConversation.bind(store);
        let appended: (() => void) | undefined;
        jest.spyOn(store, 'appendTurnAndUpdateConversation').mockImplementation(async (...args) => {
            await append(...args); appended?.();
        });
        await view.onOpen();
        const submit = async (prompt: string) => {
            const invoked = new Promise<StreamCall>(notify => {
                mockStreamLLM.mockImplementationOnce((text, onChunk, signal, chatHistory, options = {}) => new Promise<void>((resolve, reject) => {
                    const call = { prompt: text, onChunk, signal, chatHistory, options, resolve, reject };
                    streamCalls.push(call); notify(call);
                }));
            });
            prefillWriting(view, prompt);
            getElementByClass(containerEl, 'send-button-visible').click();
            return invoked;
        };
        const deliver = async (call: StreamCall, messageId: string, writingContext: NonNullable<Extract<LegacyAgentEvent, { kind: 'writing-artifact' }>['writingContext']>) => {
            const persisted = new Promise<void>(resolve => { appended = resolve; });
            call.options.onEvent?.({ version: 1, turnId: 'turn', seq: 1, timestamp: 1, kind: 'writing-artifact',
                runId: 'run', requestId: call.options.writingRequest!.requestId, messageId, body: messageId,
                explanation: '', writingContext, associatedImages: [] });
            call.resolve();
            await persisted;
            await waitForTurnCompletion(view);
        };
        const first = await submit('写一封团队活动邀请函');
        expect(first.options.writingOutputProtocol).toBe('native');
        expect(first.options.writingRequest).toBeDefined();
        expect(first.options.writingContextHost?.candidates).toEqual([]);
        expect(first.options.writingContext).toBeUndefined();
        const firstScene = { writingTask: 'invitation', purpose: 'team_event', audience: 'colleagues', domain: 'work' };
        await deliver(first, 'first-native', { scene: firstScene });
        const firstVersion = (await versions.list('native-conversation'))[0];
        expect(firstVersion.scene).toEqual(firstScene);

        const second = await submit('继续改写，保留第二句的意思');
        const contextHost = second.options.writingContextHost!;
        expect(contextHost.candidates.map(version => version.id)).toEqual([firstVersion.id]);
        expect(contextHost.isParentCurrent(firstVersion)).toBe(true);
        expect(second.options.writingContext).toBeUndefined();
        const secondScene = { ...firstScene, audience: 'friends', domain: 'personal' };
        await contextHost.styles.prepare(secondScene, { remainingTextChars: 3000, remainingMemoryChars: 2000 });
        expect(prepare).toHaveBeenCalledWith(secondScene, expect.any(Object));
        await deliver(second, 'second-native', { parentVersionId: firstVersion.id, scene: secondScene });
        const secondVersion = (await versions.list('native-conversation')).find(version => version.messageId === 'second-native')!;
        expect(secondVersion.parentVersionId).toBe(firstVersion.id);
        expect(secondVersion.scene).toEqual(secondScene);

        const third = await submit('另写一段完全无关的咖啡文案');
        await deliver(third, 'third-native', {});
        const thirdVersion = (await versions.list('native-conversation')).find(version => version.messageId === 'third-native')!;
        expect(thirdVersion.parentVersionId).toBeUndefined();
        expect(thirdVersion.scene).toBeUndefined();
        expect(contextHost.isCurrent()).toBe(false);
    });

    it('keeps an explicitly selected edited draft as a native candidate without requiring message history', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'edited-candidate' });
        await manager.initialize();
        const versions = new WritingVersionService(store);
        let conversation = await manager.startConversation('Original writing');
        const parent = await versions.create({ requestId: 'parent-request', messageId: 'parent-message',
            conversationId: conversation.id, turnIndex: 0, text: 'Original body', images: [] });
        conversation = await manager.recordTurn({ conversationId: conversation.id, turnIndex: 0, conversation,
            userPrompt: 'Original writing', entry: { kind: 'history',
                user: { role: 'user', content: 'Original writing' },
                assistant: { role: 'assistant', content: 'Original body', writingVersionId: parent.id } } });
        const edited = await versions.edit(parent.id, 'Edited body not yet sent', 'edited-before-message-history');
        expect(edited.id).not.toBe(parent.id);
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        const prepare = jest.fn(async () => ({ context: '', revisionIds: [], isCurrent: () => true }));
        Object.assign(plugin, { writingVersions: versions, writingOutputProtocol: 'native' as const,
            prepareWritingStyleForScene: prepare });
        await view.onOpen();
        const opened: WritingVersionModal[] = [];
        const open = jest.spyOn(WritingVersionModal.prototype, 'open').mockImplementation(function (this: WritingVersionModal) {
            opened.push(this);
        });
        const rawPrompt = '不要换个话题，短一点';
        try {
            for (let index = 0; index < 12 && !getElementsByClass(containerEl, 'pa-chat-writing-action').length; index++) await flushPromises();
            expect(view.chatHistory.some(message => message.writingVersionId === parent.id)).toBe(true);
            getElementByClass(containerEl, 'pa-chat-writing-action').click();
            (opened[0] as unknown as { host: { onSelect: (version: WritingVersion) => void } })
                .host.onSelect(edited);
            getTextArea(containerEl).value = rawPrompt;
            getTextArea(containerEl).dispatchEvent('input');
            getElementByClass(containerEl, 'send-button-visible').click();
            await waitForStreamCallCount(streamCalls, 1);
        } finally {
            open.mockRestore();
        }

        expect(streamCalls[0].options.userText).toBe(rawPrompt);
        expect(streamCalls[0].options.writingContextHost?.selectedParentVersionId).toBe(edited.id);
        expect(streamCalls[0].options.writingContextHost?.candidates.map(version => version.id))
            .toEqual(expect.arrayContaining([parent.id, edited.id]));
        streamCalls[0].resolve();
        await waitForTurnCompletion(view);
    });

    it.each([undefined, '先说明本次写作的取舍。'])('freezes a host-bound artifact independently of its preamble (%s)', async (preamble) => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'writing-conversation' });
        const versions = new WritingVersionService(store);
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        Object.assign(plugin, { writingVersions: versions });
        await view.onOpen();
        prefillWriting(view, '帮我写一段旅行文案');
        getElementByClass(containerEl, 'send-button-visible').click();
        await flushPromises();
        const call = streamCalls[0];
        expect(call.options.writingRequest?.requestId).toBeTruthy();
        const raw = '{"body":"不直接展示整个 envelope"}';
        emitCanonical(call, canonicalEvent({ type: 'agent_start' }));
        emitCanonical(call, canonicalEvent({ type: 'turn_start', metadata: { hostContext: { sourceRecords: [
            { kind: 'context-used', dedupKey: 'note:A.md', path: 'A.md', sourceBoundary: 'read-only-tool', citationEligible: true },
            { kind: 'context-used', dedupKey: 'note:B.md', path: 'B.md', sourceBoundary: 'read-only-tool', citationEligible: true },
        ] } } }));
        emitCanonical(call, canonicalEvent({ type: 'message_end', message: assistantMessage('writing_answer', [{ type: 'text', text: raw }]) }));
        expect(allText(containerEl)).not.toContain(raw);
        const generationInput = writingGenerationInput('B.md');
        const artifact = { version: 1 as const, turnId: 'turn_1', seq: 10, timestamp: 1,
            kind: 'writing-artifact' as const, runId: 'run_1', requestId: call.options.writingRequest!.requestId,
            messageId: 'writing_answer', body: '  海边的风。\n带着盐味。🙂', explanation: '辅助说明单独保留',
            preamble, generationInput };
        call.options.onEvent?.(artifact);
        call.options.onEvent?.(artifact);
        call.resolve();
        await waitForTurnCompletion(view);
        const stored = await versions.list('writing-conversation');
        expect(stored).toHaveLength(1);
        expect(stored[0].text).toBe(artifact.body);
        expect(stored[0].explanation).toBe(artifact.explanation);
        expect(stored[0].generationInput).toEqual(writingGenerationInput('B.md'));
        expect(stored[0].backgroundSourceRefs).toEqual([{ path: 'B.md' }]);
        generationInput.task.state = 'unknown';
        expect((await versions.list('writing-conversation'))[0].generationInput).toEqual(writingGenerationInput('B.md'));
        expect(view.chatHistory[1].content).toBe(preamble ? `${preamble}\n\n${artifact.body}` : artifact.body);
        expect((await store.getTurns('writing-conversation'))[0].assistant.content)
            .toBe(preamble ? `${preamble}\n\n${artifact.body}` : artifact.body);
        expect(view.chatHistory[1].writingVersionId).toBe(stored[0].id);
        expect((await store.getTurns('writing-conversation'))[0].assistant.writingVersionId).toBe(stored[0].id);
        expect(getElementsByClass(containerEl, 'pa-chat-writing-action')).toHaveLength(1);
        expect(allText(containerEl)).not.toContain(raw);
    });

    it('retains incomplete writing separately and does not infer an artifact from valid-looking JSON', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'recovery-conversation' });
        const versions = new WritingVersionService(store);
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        Object.assign(plugin, { writingVersions: versions });
        await view.onOpen();
        prefillWriting(view, '重写文案');
        getElementByClass(containerEl, 'send-button-visible').click();
        await flushPromises();
        const call = streamCalls[0];
        const rawText = '{"kind":"pa.writing","body":"被截断的输出也不自动采纳"}';
        call.options.onEvent?.({ version: 1, turnId: 'turn_1', seq: 10, timestamp: 1,
            kind: 'writing-recovery', runId: 'run_1', requestId: call.options.writingRequest!.requestId,
            messageId: 'incomplete_answer', rawText, reason: 'provider_incomplete' });
        call.resolve();
        await waitForTurnCompletion(view);
        expect(await versions.list('recovery-conversation')).toEqual([]);
        expect(view.chatHistory[1].writingRecovery?.rawText).toBe(rawText);
        expect(view.chatHistory[1].content).not.toContain(rawText);
        expect((await store.getTurns('recovery-conversation'))[0].assistant.writingRecovery?.rawText).toBe(rawText);
        expect(allText(containerEl)).not.toContain(rawText);
        expect(getElementsByClass(containerEl, 'pa-chat-writing-action')).toHaveLength(1);
    });

    it.each(['completed', 'incomplete'] as const)('explains withdrawn writing preview after a %s model turn and preserves final status on reopen', async (turnStatus) => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'source-change-conversation' });
        const versions = new WritingVersionService(store);
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        Object.assign(plugin, { writingVersions: versions, writingOutputProtocol: 'native', prepareWritingStyleForScene: jest.fn() });
        await view.onOpen();
        prefillWriting(view, '帮我写一段解释这个原则的文案');
        getElementByClass(containerEl, 'send-button-visible').click();
        await flushPromises();
        const call = streamCalls[0];
        emitCanonical(call, canonicalEvent({ type: 'agent_start' }));
        emitCanonical(call, canonicalEvent({ type: 'turn_start' }));
        emitCanonical(call, canonicalEvent({ type: 'message_start', message: assistantMessage('withdrawn-answer', []) }));
        const shared = { version: 1 as const, turnId: 'turn_1', seq: 10, timestamp: 1,
            runId: 'run_1', requestId: call.options.writingRequest!.requestId, messageId: 'withdrawn-answer' };
        call.options.onEvent?.({ ...shared, kind: 'writing-preview', text: 'WITHDRAWN_ANSWER' });
        await flushPromises();
        call.options.onEvent?.({ ...shared, kind: 'writing-preview', text: '' });
        const metadata = { diagnostics: [{ type: 'assistant_source_changed' }] };
        emitCanonical(call, canonicalEvent({ type: 'turn_end', status: turnStatus, metadata }));
        emitCanonical(call, canonicalEvent({ type: 'agent_end', status: 'incomplete', metadata }));
        call.options.onEvent?.({ ...shared, kind: 'writing-recovery', rawText: '', previewText: '', reason: 'source_changed' });
        call.resolve();
        await waitForTurnCompletion(view);
        const hint = 'The sources used for this answer changed, so the answer was not kept. Please ask again.';
        expect(view.chatHistory[1]).toMatchObject({ content: hint, canonicalTurn: { status: 'incomplete' },
            writingRecovery: { reason: 'source_changed', rawText: '' } });
        expect(getElementByClass(containerEl, 'thinking-status-summary').textContent).toBe('Answer incomplete');
        expect(allText(containerEl)).not.toContain('WITHDRAWN_ANSWER');
        expect(allText(containerEl)).not.toContain('Select the intended text from the original response');
        await view.onClose();
        const restored = createView({ chatHistoryManager: manager });
        Object.assign(restored.plugin, { writingVersions: versions });
        await restored.view.onOpen();
        for (let i = 0; i < 8; i++) await flushPromises();
        expect(restored.view.chatHistory[1].content).toBe(hint);
        expect(getElementByClass(restored.containerEl, 'thinking-status-summary').textContent).toBe('Answer incomplete');
        expect(allText(restored.containerEl)).not.toContain('WITHDRAWN_ANSWER');
        await restored.view.onClose();
        versions.dispose();
    });

    it('withdraws ordinary final text when its source is revoked before delivery and after reload', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'ordinary-source-revoked' });
        const { view, containerEl } = createView({ chatHistoryManager: manager });
        await view.onOpen();
        view.prefillComposer('Explain the current note');
        getElementByClass(containerEl, 'send-button-visible').click();
        await flushPromises();
        const call = streamCalls[0];
        emitCanonical(call, canonicalEvent({ type: 'agent_start' }));
        emitCanonical(call, canonicalEvent({ type: 'turn_start' }));
        emitCanonical(call, canonicalEvent({ type: 'message_end',
            message: assistantMessage('revoked_answer', [{ type: 'text', text: 'REVOKED_NOTE_FACT' }]) }));
        const metadata = { diagnostics: [{ type: 'assistant_source_changed' }] };
        emitCanonical(call, canonicalEvent({ type: 'turn_end', status: 'incomplete', metadata }));
        emitCanonical(call, canonicalEvent({ type: 'agent_end', status: 'incomplete', metadata }));
        call.resolve();
        await waitForTurnCompletion(view);

        const hint = 'The sources used for this answer changed, so the answer was not kept. Please ask again.';
        expect(view.chatHistory[1].content).toBe(hint);
        expect(view.chatHistory[1].canonicalTurn?.status).toBe('incomplete');
        expect(view.chatHistory[1].canonicalTurn?.committedFinalText).toBe('');
        expect(JSON.stringify(view.chatHistory[1].canonicalTurn?.messages)).not.toContain('REVOKED_NOTE_FACT');
        expect((await store.getTurns('ordinary-source-revoked'))[0].assistant.content).toBe(hint);
        expect(view.result).toBe('');
        expect(allText(containerEl)).not.toContain('REVOKED_NOTE_FACT');
        expect(getButtonsByText(containerEl, 'Add to Editor')).toHaveLength(0);

        await view.onClose();
        const restored = createView({ chatHistoryManager: manager });
        await restored.view.onOpen();
        for (let i = 0; i < 8; i++) await flushPromises();
        expect(restored.view.chatHistory[1].content).toBe(hint);
        expect(allText(restored.containerEl)).not.toContain('REVOKED_NOTE_FACT');
        await restored.view.onClose();
    });

    it.each([false, true])('keeps preview/recovery and truthful status after reopen (user cancel=%s)', async (cancelled) => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'preview-conversation' });
        const versions = new WritingVersionService(store);
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        Object.assign(plugin, { writingVersions: versions });
        await view.onOpen();
        prefillWriting(view, '写一段旅行文案');
        getElementByClass(containerEl, 'send-button-visible').click();
        await flushPromises();
        const call = streamCalls[0];
        emitCanonical(call, canonicalEvent({ type: 'agent_start' }));
        emitCanonical(call, canonicalEvent({ type: 'turn_start' }));
        emitCanonical(call, canonicalEvent({ type: 'message_start', message: assistantMessage('preview-answer', []) }));
        const shared = { version: 1 as const, turnId: 'turn_1', seq: 10, timestamp: 1,
            runId: 'run_1', requestId: call.options.writingRequest!.requestId, messageId: 'preview-answer' };
        const text = '  海边的风。\n保留这段未完成的正文。🌊';
        call.options.onEvent?.({ ...shared, kind: 'writing-preview', text });
        for (let i = 0; i < 6; i++) await flushPromises();
        expect(allText(containerEl)).toContain('保留这段未完成的正文');
        expect(await versions.list('preview-conversation')).toEqual([]);
        expect(await store.getTurns('preview-conversation')).toEqual([
            expect.objectContaining({ assistant: expect.objectContaining({
                agentExecution: expect.objectContaining({ state: 'running' }),
            }) }),
        ]);
        if (cancelled) getButtonByClass(containerEl, 'cancel-button').click();
        emitCanonical(call, canonicalEvent({ type: 'turn_end', status: cancelled ? 'aborted' : 'completed_with_warning' }));
        emitCanonical(call, canonicalEvent({ type: 'agent_end', status: cancelled ? 'aborted' : 'completed_with_warning' }));
        call.options.onEvent?.({ ...shared, kind: 'writing-recovery', rawText: '{"body":"partial', previewText: text, reason: 'incomplete' });
        if (cancelled) {
            call.options.onEvent?.({ ...shared, kind: 'writing-preview', text: 'late cancelled text' });
            call.reject(new DOMException('Aborted', 'AbortError'));
        } else call.resolve();
        await waitForTurnCompletion(view);
        expect(view.chatHistory[1].content).toBe(text);
        expect(view.chatHistory[1].shareCardEligible).toBe(false);
        expect(view.chatHistory[1].canonicalTurn?.status).toBe(cancelled ? 'aborted' : 'completed_with_warning');
        expect(allText(containerEl)).not.toContain('late cancelled text');
        expect((await store.getTurns('preview-conversation'))[0].assistant.content).toBe(text);
        expect(await versions.list('preview-conversation')).toEqual([]);
        expect(getElementsByClass(containerEl, 'pa-chat-writing-recovery-notice')).toHaveLength(1);
        await view.onClose();
        const restored = createView({ chatHistoryManager: manager });
        Object.assign(restored.plugin, { writingVersions: versions });
        await restored.view.onOpen();
        for (let i = 0; i < 8; i++) await flushPromises();
        expect(restored.view.chatHistory[1].content).toBe(text);
        expect(restored.view.chatHistory[1].canonicalTurn?.status).toBe(cancelled ? 'aborted' : 'completed_with_warning');
        expect(restored.view.result).toBe('');
        expect(getButtonsByText(restored.containerEl, 'Add to Editor')).toHaveLength(0);
        expect(restored.view.chatHistory[1].runtimeWarnings).toContainEqual(expect.objectContaining({
            type: cancelled ? 'user_abort' : 'partial_output_error',
        }));
        if (cancelled) expect(allText(restored.containerEl)).toContain('Generation cancelled');
        expect(getElementsByClass(restored.containerEl, 'pa-chat-writing-recovery-notice')).toHaveLength(1);
    });

    it.each(['artifact', 'recovery', 'continue'] as const)('does not restore parent images after the host supplies an empty %s material snapshot', async (kind) => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'subset-writing' });
        const versions = new WritingVersionService(store);
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        Object.assign(plugin, { writingVersions: versions });
        await view.onOpen();
        prefillWriting(view, '帮我写一段旅行文案');
        getElementByClass(containerEl, 'send-button-visible').click();
        await flushPromises();
        const first = streamCalls[0];
        const material: MessageImage = { ordinal: 1, label: 'source.png', ref: { assetId: 'png', contentHash: 'a'.repeat(64) } };
        await store.putImageAsset({ id: 'png', originalHash: material.ref.contentHash, source: 'vault_reference',
            originalPath: 'source.png', detectedMime: 'image/png', byteLength: 3, acquisition: 'original_file',
            anchorPath: 'PA Chat.md', anchorKind: 'logical_root', state: 'available', createdAt: 1, owners: [] });
        const envelope = { version: 1 as const, turnId: 'turn_1', seq: 10, timestamp: 1, runId: 'run_1' };
        first.options.onEvent?.({ ...envelope, kind: 'writing-artifact', requestId: first.options.writingRequest!.requestId,
            messageId: 'parent', body: 'Parent body', explanation: '', associatedImages: [material] });
        first.resolve();
        await waitForTurnCompletion(view);
        const parent = (await versions.list('subset-writing')).find(version => version.messageId === 'parent');
        expect(parent).toBeDefined();
        const openedParents: WritingVersionModal[] = [];
        const openParent = jest.spyOn(WritingVersionModal.prototype, 'open').mockImplementation(function (this: WritingVersionModal) {
            openedParents.push(this);
        });
        try {
            getElementsByClass(containerEl, 'pa-chat-writing-action').at(-1)!.click();
            (openedParents[0] as unknown as { host: { onSelect: (version: WritingVersion) => void } })
                .host.onSelect(parent!);
        } finally {
            openParent.mockRestore();
        }
        getTextArea(containerEl).value = '短一点';
        getTextArea(containerEl).dispatchEvent('input');
        expect(getButtonByClass(containerEl, 'send-button-visible').disabled).toBe(false);
        getElementByClass(containerEl, 'send-button-visible').click();
        await flushPromises();
        const next = streamCalls[1];
        expect(next.options.writingContext).toMatchObject({ parentVersionId: parent!.id, associatedImages: [material] });
        const shared = { ...envelope, requestId: next.options.writingRequest!.requestId, messageId: 'subset', associatedImages: [] };
        next.options.onEvent?.(kind === 'artifact'
            ? { ...shared, kind: 'writing-artifact', body: 'Text without images', explanation: '' }
            : { ...shared, kind: 'writing-recovery', rawText: 'Candidate without images', reason: 'incomplete' });
        next.resolve();
        await waitForTurnCompletion(view);
        const turns = await store.getTurns('subset-writing');
        expect(turns[1].assistant.images).toEqual([]);
        const stored = await versions.list('subset-writing');
        expect(stored.find((version) => version.messageId === 'parent')?.associatedImages).toEqual([material]);
        if (kind === 'artifact') expect(stored.find((version) => version.messageId === 'subset')?.associatedImages).toEqual([]);
        else if (kind === 'continue') {
            prefillWriting(view, '继续刚才的文案任务');
            getElementByClass(containerEl, 'send-button-visible').click();
            await flushPromises();
            const continuation = streamCalls[2];
            expect(continuation.options.writingMaterialContext).toBeUndefined();
            expect(continuation.options.writingContext).toBeUndefined();
            continuation.resolve();
            await waitForTurnCompletion(view);
        } else {
            expect(stored).toHaveLength(1);
            const opened: WritingRecoveryModal[] = [];
            const open = jest.spyOn(WritingRecoveryModal.prototype, 'open').mockImplementation(function (this: WritingRecoveryModal) { opened.push(this); });
            getElementsByClass(containerEl, 'pa-chat-writing-action').at(-1)!.click();
            const modal = opened[0];
            const root = new MockElement('div');
            modal.contentEl = root as unknown as HTMLElement;
            modal.onOpen();
            const area = walkAll(root, (element) => element.tagName === 'textarea')[0];
            const buttons = walkAll(root, (element) => element.tagName === 'button');
            Object.assign(area, { selectionStart: 0, selectionEnd: 'Candidate without images'.length });
            buttons[0].click(); await buttons[1].click();
            for (let i = 0; i < 8; i++) await flushPromises();
            const recovered = (await versions.list('subset-writing')).find((version) => version.messageId === 'subset');
            expect(recovered?.text).toBe('Candidate without images');
            expect(recovered?.associatedImages).toEqual([]);
            modal.onClose();
            open.mockRestore();
        }
        await view.onClose();
    });

    it.each([true, false])('requires confirmation without a generation snapshot even with a live source receipt: current=%s', async (sourceCurrent) => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'guarded-recovery' });
        const versions = new WritingVersionService(store);
        const createVersion = jest.spyOn(versions, 'create');
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        Object.assign(plugin, { writingVersions: versions });
        await view.onOpen();
        prefillWriting(view, '请起草一段文案');
        getElementByClass(containerEl, 'send-button-visible').click();
        await flushPromises();
        const call = streamCalls[0];
        let allowed = true;
        call.options.onEvent?.({ version: 1, turnId: 'turn_1', seq: 10, timestamp: 1,
            kind: 'writing-recovery', runId: 'run_1', requestId: call.options.writingRequest!.requestId,
            messageId: 'guarded_answer', rawText: 'prefix BODY suffix', reason: 'invalid_output',
            isSourceCurrent: () => allowed });
        call.resolve();
        await waitForTurnCompletion(view);
        allowed = sourceCurrent;
        const openedRecoveries: WritingRecoveryModal[] = [];
        const openRecovery = jest.spyOn(WritingRecoveryModal.prototype, 'open').mockImplementation(function (this: WritingRecoveryModal) { openedRecoveries.push(this); });
        try {
            getElementByClass(containerEl, 'pa-chat-writing-action').click();
            const recoveryModal = openedRecoveries[0];
            const modalRoot = new MockElement('div');
            recoveryModal.contentEl = modalRoot as unknown as HTMLElement;
            recoveryModal.onOpen();
            expect(allText(modalRoot)).toContain('The old source record is incomplete');
            const commit = (recoveryModal as unknown as { commit: (text: string, origin: 'ai_generated') => Promise<WritingVersion> }).commit;
            await expect(commit('BODY', 'ai_generated')).rejects.toThrow('source confirmation');
            expect(await versions.list('guarded-recovery')).toEqual([]);
            const areas = walkAll(modalRoot, (element) => element.tagName === 'textarea');
            const buttons = walkAll(modalRoot, (element) => element.tagName === 'button');
            Object.assign(areas[0], { selectionStart: 7, selectionEnd: 11 });
            buttons[0].click(); await buttons[1].click();
            for (let i = 0; i < 8; i++) await flushPromises();
            const recovered = await versions.list('guarded-recovery');
            expect(plugin.prepareWritingRecoverySources).not.toHaveBeenCalled();
            expect(recovered).toHaveLength(sourceCurrent ? 1 : 0);
            if (sourceCurrent) {
                expect(recovered[0].text).toBe('BODY');
                expect(recovered[0].referenceScope).toBeUndefined();
                expect(createVersion).toHaveBeenCalledWith(expect.objectContaining({ referenceScopeUnverified: true }),
                    expect.any(Function));
            }
            const saved = (await store.getTurns('guarded-recovery'))[0].assistant;
            expect(saved.writingVersionId).toBe(recovered[0]?.id);
            expect(saved.writingRecovery).not.toHaveProperty('isSourceCurrent');
            expect(saved.writingRecovery?.rawText).toBe('prefix BODY suffix');
            recoveryModal.onClose();
        } finally {
            openRecovery.mockRestore();
            await view.onClose();
        }
    });

    it('requires confirmation for an unreplayable editor snapshot even with a live source receipt', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'editor-recovery' });
        const versions = new WritingVersionService(store);
        const createVersion = jest.spyOn(versions, 'create');
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        Object.assign(plugin, { writingVersions: versions });
        await view.onOpen();
        prefillWriting(view, '请起草一段文案');
        getElementByClass(containerEl, 'send-button-visible').click();
        await flushPromises();
        const generationInput: GenerationInputSnapshotV2 = { ...writingGenerationInput(), schemaVersion: 2,
            task: { state: 'identified', sources: [{ purpose: 'task_material', kind: 'context-used',
                boundary: 'current-note', dedupKey: 'note:Source.md', path: 'Source.md',
                revision: { state: 'identified', basis: 'editor_snapshot',
                    digest: { algorithm: 'sha1', scope: 'editor_projection', value: 'a'.repeat(40) } } }] },
            lineage: { state: 'unknown' } };
        const call = streamCalls[0];
        call.options.onEvent?.({ version: 1, turnId: 'turn_1', seq: 10, timestamp: 1,
            kind: 'writing-recovery', runId: 'run_1', requestId: call.options.writingRequest!.requestId,
            messageId: 'editor_answer', rawText: 'prefix BODY suffix', reason: 'invalid_output',
            generationInput, isSourceCurrent: () => true });
        call.resolve();
        await waitForTurnCompletion(view);
        const opened: WritingRecoveryModal[] = [];
        const open = jest.spyOn(WritingRecoveryModal.prototype, 'open').mockImplementation(function (this: WritingRecoveryModal) {
            opened.push(this);
        });
        try {
            getElementByClass(containerEl, 'pa-chat-writing-action').click();
            const modal = opened[0];
            const root = new MockElement('div');
            modal.contentEl = root as unknown as HTMLElement;
            modal.onOpen();
            expect(allText(root)).toContain('The old source record is incomplete');
            const commit = (modal as unknown as { commit: (text: string, origin: 'ai_generated') => Promise<WritingVersion> }).commit;
            await expect(commit('BODY', 'ai_generated')).rejects.toThrow('source confirmation');
            expect(await versions.list('editor-recovery')).toEqual([]);
            const areas = walkAll(root, element => element.tagName === 'textarea');
            const buttons = walkAll(root, element => element.tagName === 'button');
            Object.assign(areas[0], { selectionStart: 7, selectionEnd: 11 });
            buttons[0].click();
            await buttons[1].click();
            for (let i = 0; i < 8; i++) await flushPromises();
            expect((await versions.list('editor-recovery'))[0]).toMatchObject({ text: 'BODY' });
            expect((await versions.list('editor-recovery'))[0].referenceScope).toBeUndefined();
            expect(createVersion).toHaveBeenCalledWith(expect.objectContaining({ referenceScopeUnverified: true }),
                expect.any(Function));
            modal.onClose();
        } finally { open.mockRestore(); await view.onClose(); }
    });

    it.each([true, false])('rechecks v2 Writing ancestry with a live receipt: direct parent=%s', async (directParent) => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'parent-recovery' });
        const versions = new WritingVersionService(store);
        const createVersion = jest.spyOn(versions, 'create');
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        Object.assign(plugin, { writingVersions: versions });
        await view.onOpen();
        prefillWriting(view, '继续已有文案');
        getElementByClass(containerEl, 'send-button-visible').click();
        await flushPromises();
        const parent = await versions.create({ requestId: 'seed-request', messageId: 'seed-message',
            conversationId: 'parent-recovery', turnIndex: 0, text: 'Parent body', images: [] });
        createVersion.mockClear();
        const parentVersionId = parent.id;
        const parentHash = parent.textHash;
        const generationInput: GenerationInputSnapshotV2 = { schemaVersion: 2, inputPurpose: 'writing',
            task: { state: 'none', sources: [] }, personal: { state: 'none' }, insights: { state: 'none' },
            style: { state: 'none' }, images: [], pagelet: { state: 'none' },
            parent: directParent ? { state: 'identified', versionId: parentVersionId,
                textHash: { algorithm: 'sha256', value: parentHash } } : { state: 'none' },
            lineage: toGenerationInputLineage(completeInputLineage([
                { kind: 'user-text', messageId: 'child-user' },
                { kind: 'writing-version', versionId: parentVersionId, textHash: parentHash },
            ]), []),
        };
        const call = streamCalls[0];
        call.options.onEvent?.({ version: 1, turnId: 'turn_1', seq: 10, timestamp: 1,
            kind: 'writing-recovery', runId: 'run_1', requestId: call.options.writingRequest!.requestId,
            messageId: 'parent-answer', rawText: 'prefix BODY suffix', reason: 'invalid_output',
            ...(directParent ? { writingContext: { parentVersionId } } : {}),
            generationInput, isSourceCurrent: () => true });
        call.resolve();
        await waitForTurnCompletion(view);
        expect((await store.getTurns('parent-recovery'))[0]?.assistant.writingRecovery?.generationInput)
            .toEqual(generationInput);
        if (directParent) plugin.prepareWritingRecoverySources.mockRejectedValue(new Error('Personal source revoked'));
        else plugin.prepareWritingRecoverySources.mockResolvedValue({ isCurrent: () => true, lineageComplete: false });
        const opened: WritingRecoveryModal[] = [];
        const open = jest.spyOn(WritingRecoveryModal.prototype, 'open').mockImplementation(function (this: WritingRecoveryModal) {
            opened.push(this);
        });
        try {
            getElementByClass(containerEl, 'pa-chat-writing-action').click();
            const modal = opened[0];
            const root = new MockElement('div');
            modal.contentEl = root as unknown as HTMLElement;
            modal.onOpen();
            expect(allText(root)).toContain('The old source record is incomplete');
            const areas = walkAll(root, element => element.tagName === 'textarea');
            const buttons = walkAll(root, element => element.tagName === 'button');
            Object.assign(areas[0], { selectionStart: 7, selectionEnd: 11 });
            buttons[0].click();
            const commit = (modal as unknown as { commit: (text: string, origin: 'ai_generated',
                confirmedIncompleteSources: boolean) => Promise<WritingVersion> }).commit;
            if (directParent) await expect(commit('BODY', 'ai_generated', true))
                .rejects.toThrow('Writing persistence unavailable');
            else {
                const saved = await commit('BODY', 'ai_generated', true);
                expect(saved.referenceScope).toBeUndefined();
                expect(createVersion).toHaveBeenCalledWith(expect.objectContaining({ referenceScopeUnverified: true }),
                    expect.any(Function));
            }
            expect(plugin.prepareWritingRecoverySources).toHaveBeenCalledWith(expect.objectContaining({ generationInput }),
                [], 'parent-recovery', expect.any(Object), 'combined');
            if (directParent) {
                expect(createVersion).not.toHaveBeenCalled();
                expect(await versions.list('parent-recovery')).toEqual([parent]);
            }
            modal.onClose();
        } finally { open.mockRestore(); await view.onClose(); }
    });

    it.each(['valid', 'edited', 'rejected', 'revoked_before_write', 'missing_host', 'closed_during_prepare'] as const)(
        'requires explicit recovery confirmation after history reload and checks recorded sources: %s', async (outcome) => {
            const store = new MemoryChatHistoryStore();
            const manager = new ChatHistoryManager({ store, generateId: () => 'reloaded-recovery' });
            const versions = new WritingVersionService(store);
            const initial = createView({ chatHistoryManager: manager });
            Object.assign(initial.plugin, { writingVersions: versions });
            await initial.view.onOpen();
            prefillWriting(initial.view, '写一段文案');
            getElementByClass(initial.containerEl, 'send-button-visible').click();
            await flushPromises();
            const call = streamCalls[0];
            emitCanonical(call, canonicalEvent({ type: 'agent_start' }));
            emitCanonical(call, canonicalEvent({ type: 'turn_start', metadata: { hostContext: {
                sourceRecords: [{ kind: 'context-used', dedupKey: 'note:Source.md', path: 'Source.md',
                    sourceBoundary: 'read-only-tool', citationEligible: true }],
            } } }));
            const generationInput = writingGenerationInput('Source.md');
            call.options.onEvent?.({ version: 1, turnId: 'turn_1', seq: 10, timestamp: 1,
                kind: 'writing-recovery', runId: 'run_1', requestId: call.options.writingRequest!.requestId,
                messageId: 'old_answer', rawText: 'prefix BODY suffix', reason: 'invalid_output',
                generationInput,
                isSourceCurrent: () => true });
            emitCanonical(call, canonicalEvent({ type: 'agent_end', status: 'completed_with_warning' }));
            call.resolve();
            await waitForTurnCompletion(initial.view);
            await initial.view.onClose();
            const before = (await store.getTurns('reloaded-recovery'))[0].assistant.writingRecovery;
            if (!before) throw new Error('Expected persisted recovery fixture');
            expect(before).not.toHaveProperty('isSourceCurrent');
            expect(before.generationInput).toEqual(writingGenerationInput('Source.md'));
            generationInput.task.state = 'unknown';
            expect((await store.getTurns('reloaded-recovery'))[0].assistant.writingRecovery?.generationInput)
                .toEqual(writingGenerationInput('Source.md'));
            const restored = createView({ chatHistoryManager: manager });
            Object.assign(restored.plugin, { writingVersions: versions });
            let allowed = true;
            let releasePreparation!: () => void;
            let markPreparing!: () => void;
            const preparing = new Promise<void>((resolve) => { markPreparing = resolve; });
            const preparation = new Promise<void>((resolve) => { releasePreparation = resolve; });
            restored.plugin.prepareWritingRecoverySources.mockImplementation(async () => {
                if (outcome === 'rejected') throw new Error('Source no longer allowed');
                if (outcome === 'closed_during_prepare') { markPreparing(); await preparation; }
                return { isCurrent: () => allowed };
            });
            if (outcome === 'missing_host') Object.assign(restored.plugin, { prepareWritingRecoverySources: undefined });
            if (outcome === 'revoked_before_write') {
                const put = store.putWritingVersion.bind(store);
                jest.spyOn(store, 'putWritingVersion').mockImplementation(async (version, assertSourceCurrent) => {
                    allowed = false;
                    return put(version, assertSourceCurrent);
                });
            }
            await restored.view.onOpen();
            for (let i = 0; i < 8; i++) await flushPromises();
            const opened: WritingRecoveryModal[] = [];
            const open = jest.spyOn(WritingRecoveryModal.prototype, 'open').mockImplementation(function (this: WritingRecoveryModal) { opened.push(this); });
            try {
                getElementByClass(restored.containerEl, 'pa-chat-writing-action').click();
                const modal = opened[0];
                const root = new MockElement('div');
                modal.contentEl = root as unknown as HTMLElement;
                modal.onOpen();
                expect(allText(root)).toContain('The old source record is incomplete');
                const areas = walkAll(root, (element) => element.tagName === 'textarea');
                const buttons = walkAll(root, (element) => element.tagName === 'button');
                expect(allText(buttons[1])).toBe('Confirm and recover as an AI draft');
                expect(await versions.list('reloaded-recovery')).toEqual([]);
                if (outcome !== 'missing_host') expect(restored.plugin.prepareWritingRecoverySources).not.toHaveBeenCalled();
                Object.assign(areas[0], { selectionStart: 7, selectionEnd: 11 });
                buttons[0].click();
                // The commit boundary itself rejects a caller that skipped the
                // confirmation button, even after selecting a body.
                const commit = (modal as unknown as { commit: (text: string, origin: 'ai_generated') => Promise<WritingVersion> }).commit;
                await expect(commit('BODY', 'ai_generated')).rejects.toThrow('source confirmation');
                expect(await versions.list('reloaded-recovery')).toEqual([]);
                if (outcome === 'edited') areas[1].value = 'MY BODY';
                const saved = buttons[1].click();
                if (outcome === 'closed_during_prepare') {
                    await preparing;
                    const closing = restored.view.onClose();
                    releasePreparation();
                    await closing;
                }
                await saved;
                for (let i = 0; i < 8; i++) await flushPromises();
                const result = await versions.list('reloaded-recovery');
                expect(result).toHaveLength(outcome === 'valid' || outcome === 'edited' ? 1 : 0);
                if (outcome === 'valid' || outcome === 'edited') {
                    expect(restored.plugin.prepareWritingRecoverySources).toHaveBeenCalledWith(before, [], 'reloaded-recovery',
                        expect.objectContaining({ sourceRecords: expect.arrayContaining([
                            expect.objectContaining({ path: 'Source.md', kind: 'context-used' }),
                        ]) }), 'combined');
                    expect(result[0]).toMatchObject({ text: outcome === 'edited' ? 'MY BODY' : 'BODY',
                        origin: outcome === 'edited' ? 'user_edited' : 'ai_generated',
                        backgroundSourceRefs: [{ path: 'Source.md' }], styleRevisionIds: [],
                        generationInput: writingGenerationInput('Source.md') });
                    expect(result[0].referenceScope).toBeUndefined();
                    expect(result[0]).not.toHaveProperty('referenceScopeUnverified');
                    const edited = await versions.edit(result[0].id, 'Later edit', 'edit-recovery');
                    expect(edited.referenceScope).toBeUndefined();
                }
                expect((await store.getTurns('reloaded-recovery'))[0].assistant.writingRecovery).toEqual(before);
                expect(streamCalls).toHaveLength(1);
                modal.onClose();
            } finally { open.mockRestore(); await restored.view.onClose(); }
        });

    it('revalidates a complete persisted generation identity without the legacy confirmation warning', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'complete-reloaded-recovery' });
        const versions = new WritingVersionService(store);
        const initial = createView({ chatHistoryManager: manager });
        Object.assign(initial.plugin, { writingVersions: versions });
        await initial.view.onOpen();
        prefillWriting(initial.view, '写一段文案');
        getElementByClass(initial.containerEl, 'send-button-visible').click();
        await flushPromises();
        const call = streamCalls[0];
        call.options.onEvent?.({ version: 1, turnId: 'turn_1', seq: 10, timestamp: 1,
            kind: 'writing-recovery', runId: 'run_1', requestId: call.options.writingRequest!.requestId,
            messageId: 'complete_answer', rawText: 'prefix BODY suffix', reason: 'invalid_output',
            generationInput: writingGenerationInput() });
        call.resolve();
        await waitForTurnCompletion(initial.view);
        await initial.view.onClose();

        const restored = createView({ chatHistoryManager: manager });
        Object.assign(restored.plugin, { writingVersions: versions });
        await restored.view.onOpen();
        for (let i = 0; i < 8; i++) await flushPromises();
        const opened: WritingRecoveryModal[] = [];
        const open = jest.spyOn(WritingRecoveryModal.prototype, 'open').mockImplementation(function (this: WritingRecoveryModal) { opened.push(this); });
        try {
            getElementByClass(restored.containerEl, 'pa-chat-writing-action').click();
            const modal = opened[0];
            const root = new MockElement('div');
            modal.contentEl = root as unknown as HTMLElement;
            modal.onOpen();
            expect(allText(root)).not.toContain('The old source record is incomplete');
            const areas = walkAll(root, element => element.tagName === 'textarea');
            const buttons = walkAll(root, element => element.tagName === 'button');
            expect(allText(buttons[1])).toBe('Keep as a writing version');
            Object.assign(areas[0], { selectionStart: 7, selectionEnd: 11 });
            buttons[0].click();
            await buttons[1].click();
            for (let i = 0; i < 8; i++) await flushPromises();
            const [version] = await versions.list('complete-reloaded-recovery');
            expect(version).toMatchObject({ text: 'BODY', referenceScope: 'request',
                generationInput: writingGenerationInput() });
            expect(restored.plugin.prepareWritingRecoverySources).toHaveBeenCalledTimes(1);
            modal.onClose();
        } finally {
            open.mockRestore();
            await restored.view.onClose();
        }
    });

    it.each(['artifact', 'recovery'] as const)('persists host resolved materials for writing %s with no composer images', async (kind) => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'resolved-writing' });
        const versions = new WritingVersionService(store);
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        Object.assign(plugin, { writingVersions: versions });
        await view.onOpen();
        prefillWriting(view, '继续刚才的文案任务：请重新查看第3张图片');
        getElementByClass(containerEl, 'send-button-visible').click();
        await flushPromises();
        const call = streamCalls[0];
        const material: MessageImage = { ordinal: 3, label: 'source.png', ref: { assetId: 'png', contentHash: 'a'.repeat(64) } };
        await store.putImageAsset({ id: material.ref.assetId, originalHash: material.ref.contentHash, source: 'vault_reference',
            originalPath: 'source.png', detectedMime: 'image/png', byteLength: 3, acquisition: 'original_file',
            anchorPath: 'PA Chat.md', anchorKind: 'logical_root', state: 'available', createdAt: 1, owners: [] });
        const shared = { version: 1 as const, turnId: 'turn_1', seq: 10, timestamp: 1, runId: 'run_1',
            requestId: call.options.writingRequest!.requestId, messageId: 'writing_answer', associatedImages: [material] };
        const semanticScene = { writingTask: 'caption', purpose: 'share', audience: 'friends', domain: 'travel' };
        call.options.onEvent?.(kind === 'artifact' ? { ...shared, kind: 'writing-artifact', body: 'BODY', explanation: '' }
            : { ...shared, kind: 'writing-recovery', rawText: 'prefix BODY suffix', reason: 'invalid_output', writingContext: { scene: semanticScene } });
        call.resolve();
        await waitForTurnCompletion(view);
        const turns = await store.getTurns('resolved-writing');
        expect(turns[0].assistant.images).toEqual([material]);
        if (kind === 'artifact') expect((await versions.list('resolved-writing'))[0].associatedImages.map((image) => image.ref)).toEqual([material.ref]);
        else {
            expect(await versions.list('resolved-writing')).toEqual([]);
            expect(turns[0].assistant.writingRecovery?.scene).toEqual(semanticScene);
            await view.onClose();
            const restored = createView({ chatHistoryManager: manager });
            Object.assign(restored.plugin, { writingVersions: versions });
            await restored.view.onOpen();
            for (let i = 0; i < 8; i++) await flushPromises();
            const openedRecoveries: WritingRecoveryModal[] = [];
            const openRecovery = jest.spyOn(WritingRecoveryModal.prototype, 'open').mockImplementation(function (this: WritingRecoveryModal) { openedRecoveries.push(this); });
            getElementByClass(restored.containerEl, 'pa-chat-writing-action').click();
            const recoveryModal = openedRecoveries[0];
            const modalRoot = new MockElement('div');
            recoveryModal.contentEl = modalRoot as unknown as HTMLElement;
            recoveryModal.onOpen();
            const areas = walkAll(modalRoot, (element) => element.tagName === 'textarea');
            const buttons = walkAll(modalRoot, (element) => element.tagName === 'button');
            Object.assign(areas[0], { selectionStart: 7, selectionEnd: 11 });
            buttons[0].click(); await buttons[1].click();
            for (let i = 0; i < 8; i++) await flushPromises();
            const recovered = (await versions.list('resolved-writing'))[0];
            expect(recovered.text).toBe('BODY');
            expect(recovered.scene).toEqual(semanticScene);
            expect(recovered.associatedImages.map((image) => image.ref)).toEqual([material.ref]);
            expect((await store.getTurns('resolved-writing'))[0].assistant.writingVersionId).toBe(recovered.id);
            recoveryModal.onClose();
            openRecovery.mockRestore();
            prefillWriting(restored.view, '短一点');
            getElementByClass(restored.containerEl, 'send-button-visible').click();
            await flushPromises();
            expect(streamCalls[1].options.writingContext).toBeUndefined();
            streamCalls[1].resolve();
        }
    });

    it.each([false, true])('does not bind a failed writing material snapshot from continuation wording (reopen=%p)', async reopen => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'failed-material' });
        const versions = new WritingVersionService(store);
        let fixture = createView({ chatHistoryManager: manager });
        Object.assign(fixture.plugin, { writingVersions: versions });
        await fixture.view.onOpen();
        const material: MessageImage = { ordinal: 3, label: 'source.png', ref: { assetId: 'png', contentHash: 'a'.repeat(64) } };
        await store.putImageAsset({ id: material.ref.assetId, originalHash: material.ref.contentHash, source: 'vault_reference',
            originalPath: 'source.png', detectedMime: 'image/png', byteLength: 3, acquisition: 'original_file',
            anchorPath: 'PA Chat.md', anchorKind: 'logical_root', state: 'available', createdAt: 1, owners: [] });
        fixture.view.chatHistory.push({ role: 'user', content: 'unrelated HEIC question', images: [
            { ordinal: 1, label: 'source.heic', ref: { assetId: 'heic', contentHash: 'b'.repeat(64) } },
        ] }, { role: 'assistant', content: 'unrelated answer' });
        prefillWriting(fixture.view, '写一段旅行文案');
        const draft = (fixture.view as unknown as { composerDraft: ComposerDraft<MessageImage> }).composerDraft;
        draft.completeImport(draft.beginImport(material.label), material);
        getElementByClass(fixture.containerEl, 'send-button-visible').click();
        await flushPromises();
        const failed = streamCalls[0];
        failed.options.onEvent?.({ version: 1, turnId: 'turn_1', seq: 10, timestamp: 1, runId: 'run_1',
            kind: 'writing-recovery', requestId: failed.options.writingRequest!.requestId,
            rawText: '{"body":""}', reason: 'invalid_output' });
        failed.resolve();
        await waitForTurnCompletion(fixture.view);
        if (reopen) {
            await fixture.view.onClose();
            fixture = createView({ chatHistoryManager: manager });
            Object.assign(fixture.plugin, { writingVersions: versions });
            await fixture.view.onOpen();
            for (let i = 0; i < 8; i++) await flushPromises();
        }
        prefillWriting(fixture.view, '继续刚才的文案任务：请重新查看第3张图片');
        getElementByClass(fixture.containerEl, 'send-button-visible').click();
        await flushPromises();
        expect(streamCalls[1].options.writingMaterialContext).toBeUndefined();
        expect(streamCalls[1].options.writingContext).toBeUndefined();
        streamCalls[1].resolve();
        await waitForTurnCompletion(fixture.view);
    });

    it.each(['before_reopen', 'while_lookup', 'same_task'] as const)('does not infer a restored parent without an explicit UI selection: %s', async (timing) => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'writing-topic-boundary' });
        const versions = new WritingVersionService(store);
        const createVersion = versions.create.bind(versions);
        jest.spyOn(versions, 'create').mockImplementationOnce(async (input) => {
            // Exercise persistence that outlives the old eight-tick flush.
            for (let i = 0; i < 16; i++) await flushPromises();
            return createVersion(input);
        });
        const material: MessageImage = { ordinal: 3, label: 'travel.png', ref: { assetId: 'travel', contentHash: 'a'.repeat(64) } };
        await store.putImageAsset({ id: material.ref.assetId, originalHash: material.ref.contentHash, source: 'vault_reference',
            originalPath: 'travel.png', detectedMime: 'image/png', byteLength: 3, acquisition: 'original_file',
            anchorPath: 'PA Chat.md', anchorKind: 'logical_root', state: 'available', createdAt: 1, owners: [] });
        let fixture = createView({ chatHistoryManager: manager });
        Object.assign(fixture.plugin, { writingVersions: versions });
        await fixture.view.onOpen();
        const waitUntil = async (ready: () => boolean) => {
            const deadline = Date.now() + 2000;
            while (!ready() && Date.now() < deadline) await flushPromises();
            expect(ready()).toBe(true);
        };
        const send = async (text: string) => {
            const callIndex = streamCalls.length;
            fixture.view.prefillComposer(text);
            getElementByClass(fixture.containerEl, 'send-button-visible').click();
            await waitUntil(() => streamCalls.length > callIndex);
            return streamCalls[callIndex];
        };
        const settle = async (call: StreamCall) => {
            call.resolve();
            // Finalization awaits native hashing and persistence; event-loop
            // ticks do not imply that either operation has completed.
            await waitUntil(() => fixture.view.abortController === null);
        };
        const writing = await send('@Writing 写一段旅行文案');
        writing.options.onEvent?.({ version: 1, turnId: 'turn_1', seq: 10, timestamp: 1, runId: 'run_1', kind: 'writing-artifact',
            requestId: writing.options.writingRequest!.requestId, messageId: 'travel-writing', body: 'Trip body', explanation: '', associatedImages: [material] });
        await settle(writing);
        expect((await versions.list('writing-topic-boundary'))[0].associatedImages).toHaveLength(1);
        const newTopic = async () => {
            const call = await send('换个话题，今天星期几？');
            expect(call.options.writingContext).toBeUndefined();
            call.onChunk('Today is Sunday.');
            await settle(call);
        };
        if (timing === 'before_reopen') await newTopic();
        await fixture.view.onClose();
        let release!: () => void;
        const pending = new Promise<void>((resolve) => { release = resolve; });
        const readVersion = versions.get.bind(versions);
        const lookup = jest.spyOn(versions, 'get').mockImplementation(async (id) => {
            const version = await readVersion(id);
            if (timing === 'while_lookup') await pending;
            return version;
        });
        fixture = createView({ chatHistoryManager: manager });
        Object.assign(fixture.plugin, { writingVersions: versions });
        await fixture.view.onOpen();
        await waitUntil(() => fixture.view.chatHistory.length > 0);
        if (timing !== 'before_reopen') {
            expect(lookup).toHaveBeenCalledTimes(1);
            if (timing === 'while_lookup') {
                await newTopic();
                release();
            }
            await lookup.mock.results[0].value;
        } else {
            expect(lookup).not.toHaveBeenCalled();
        }
        lookup.mockRestore();
        const short = await send('@Writing 短一点');
        expect(short.options.writingRequest).toBeDefined();
        expect(short.options.writingContext).toBeUndefined();
        expect(short.options.writingMaterialContext).toBeUndefined();
        await settle(short);
    });

    it('rejects a writing source revoked while the final version lookup is pending', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'source-admission' });
        const versions = new WritingVersionService(store);
        let release!: () => void;
        let started!: () => void;
        const waiting = new Promise<void>(resolve => { started = resolve; });
        const pending = new Promise<void>(resolve => { release = resolve; });
        jest.spyOn(store, 'getWritingVersion').mockImplementationOnce(async () => { started(); await pending; return null; });
        const put = jest.spyOn(store, 'putWritingVersion');
        let sourceCurrent = true;
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        Object.assign(plugin, { writingVersions: versions });
        await view.onOpen();
        prefillWriting(view, '写一段旅行文案');
        getElementByClass(containerEl, 'send-button-visible').click();
        await flushPromises();
        const call = streamCalls[0];
        call.options.onEvent?.({ version: 1, turnId: 'turn_1', seq: 10, timestamp: 1,
            kind: 'writing-artifact', runId: 'run_1', requestId: call.options.writingRequest!.requestId,
            messageId: 'writing_answer', body: 'Source-backed writing.', explanation: '',
            isSourceCurrent: () => sourceCurrent });
        call.resolve();
        await waiting;
        sourceCurrent = false;
        release();
        await waitForTurnCompletion(view);
        expect(put).not.toHaveBeenCalled();
        expect(await versions.list('source-admission')).toEqual([]);
        expect(view.chatHistory[1].writingVersionId).toBeUndefined();
    });

    it('keeps the writing visible and discloses when its chat turn could not be persisted', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'history-failure-conversation' });
        jest.spyOn(manager, 'recordTurn').mockImplementation(async () => {
            throw new Error('IDB quota');
        });
        const versions = new WritingVersionService(store);
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        Object.assign(plugin, { writingVersions: versions, writingSave: { subscribeState: () => () => {}, listReceipts: async () => [] } as unknown as WritingSaveAction });
        await view.onOpen();
        prefillWriting(view, '写一段旅行文案');
        getElementByClass(containerEl, 'send-button-visible').click();
        await flushPromises();
        const call = streamCalls[0];
        call.options.onEvent?.({ version: 1, turnId: 'turn_1', seq: 10, timestamp: 1,
            kind: 'writing-artifact', runId: 'run_1', requestId: call.options.writingRequest!.requestId,
            messageId: 'writing_answer', body: 'Keep this exact writing.', explanation: '' });
        call.resolve();
        await waitForTurnCompletion(view);
        expect(view.chatHistory[1].content).toBe('Keep this exact writing.');
        const versionId = view.chatHistory[1].writingVersionId;
        expect(versionId).toEqual(expect.any(String));
        expect(await versions.get(versionId!)).toMatchObject({ text: 'Keep this exact writing.' });
        const modalRoot = new MockElement('div');
        Object.assign(plugin.app.vault, { on: jest.fn(() => ({})), offref: jest.fn() });
        let openedModal: Modal | undefined;
        const openModal = jest.spyOn(Modal.prototype, 'open').mockImplementation(function (this: Modal) {
            openedModal = this;
            this.contentEl = modalRoot as unknown as HTMLElement;
            this.onOpen();
        });
        const renderModal = jest.spyOn(
            WritingVersionModal.prototype as unknown as { render: () => Promise<void> },
            'render',
        );
        try {
            getElementByClass(containerEl, 'pa-chat-writing-action').click();
            expect(openModal).toHaveBeenCalledTimes(1);
            expect(openedModal).toBeInstanceOf(WritingVersionModal);
            const rendering = renderModal.mock.results.at(-1)?.value;
            expect(rendering).toBeInstanceOf(Promise);
            await rendering;
            expect(modalRoot.children.length).toBeGreaterThan(0);
            expect(getButtonByText(modalRoot, 'Save as a note')).toBeDefined();
            expect(await store.getTurns('history-failure-conversation')).toEqual([]);
            expect(visibleChatNotificationByText(containerEl, 'chat history could not be saved')).not.toHaveLength(0);
        } finally {
            if (openedModal) openedModal.onClose();
            renderModal.mockRestore();
            openModal.mockRestore();
            versions.dispose();
        }
    });

    it('keeps only copy guidance when Writing version creation fails', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'version-failure-conversation' });
        jest.spyOn(store, 'putWritingVersion').mockRejectedValue(new Error('IDB quota'));
        const versions = new WritingVersionService(store);
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        Object.assign(plugin, { writingVersions: versions, writingSave: { subscribeState: () => () => {}, listReceipts: async () => [] } as unknown as WritingSaveAction });
        await view.onOpen();
        prefillWriting(view, '写一段旅行文案');
        getElementByClass(containerEl, 'send-button-visible').click();
        await flushPromises();
        const call = streamCalls[0];
        call.options.onEvent?.({ version: 1, turnId: 'turn_1', seq: 10, timestamp: 1,
            kind: 'writing-artifact', runId: 'run_1', requestId: call.options.writingRequest!.requestId,
            messageId: 'writing_answer', body: 'Keep this temporary writing.', explanation: '' });
        call.resolve();
        await waitForTurnCompletion(view);
        expect(view.chatHistory[1].content).toBe('Keep this temporary writing.');
        expect(view.chatHistory[1].writingVersionId).toBeUndefined();
        expect(getElementsByClass(containerEl, 'pa-chat-writing-action')).toHaveLength(0);
        expect(await versions.list('version-failure-conversation')).toEqual([]);
        expect(visibleChatNotificationByText(containerEl, 'version could not be saved')).not.toHaveLength(0);
    });

    it.each(['cancel', 'error'])('keeps writing recovery after a thrown %s without accepting a candidate', async (failure) => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'failed-writing-conversation' });
        const versions = new WritingVersionService(store);
        const material: MessageImage = { ordinal: 3, label: 'source.png', ref: { assetId: 'png', contentHash: 'a'.repeat(64) } };
        await store.putImageAsset({ id: material.ref.assetId, originalHash: material.ref.contentHash, source: 'vault_reference',
            originalPath: 'source.png', detectedMime: 'image/png', byteLength: 3, acquisition: 'original_file',
            anchorPath: 'PA Chat.md', anchorKind: 'logical_root', state: 'available', createdAt: 1, owners: [] });
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        Object.assign(plugin, { writingVersions: versions });
        await view.onOpen();
        prefillWriting(view, '写一段旅行文案');
        getElementByClass(containerEl, 'send-button-visible').click();
        await flushPromises();
        const call = streamCalls[0];
        const rawText = '{"body":"中断的原始回答"';
        call.options.onEvent?.({ version: 1, turnId: 'turn_1', seq: 10, timestamp: 1,
            kind: 'writing-recovery', runId: 'run_1', requestId: call.options.writingRequest!.requestId,
            messageId: 'failed_answer', rawText, previewText: '中断的原始回答', reason: 'incomplete', associatedImages: [material] });
        call.reject(failure === 'cancel' ? new DOMException('Cancelled', 'AbortError') : new Error('transport failed'));
        for (let i = 0; i < 8; i++) await flushPromises();
        expect(await versions.list('failed-writing-conversation')).toEqual([]);
        expect(view.chatHistory[1].writingRecovery?.rawText).toBe(rawText);
        expect(view.chatHistory[1].content).toBe('中断的原始回答');
        expect(view.chatHistory[1].shareCardEligible).toBe(false);
        expect((await store.getTurns('failed-writing-conversation'))[0].assistant.writingRecovery?.rawText).toBe(rawText);
        expect((await store.getTurns('failed-writing-conversation'))[0].assistant.images).toEqual([material]);
        expect(allText(containerEl)).not.toContain(rawText);
        expect(getElementsByClass(containerEl, 'pa-chat-writing-action')).toHaveLength(1);
    });

    it.each(['artifact', 'recovery'] as const)('ignores a stale writing %s material receipt after closing the view', async (kind) => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'stale-writing' });
        const versions = new WritingVersionService(store);
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        Object.assign(plugin, { writingVersions: versions });
        await view.onOpen();
        prefillWriting(view, '写一段旅行文案');
        getElementByClass(containerEl, 'send-button-visible').click();
        await flushPromises();
        const stale = streamCalls[0];
        await view.onClose();
        const shared = { version: 1 as const, turnId: 'turn_1', seq: 10, timestamp: 1, runId: 'run_1',
            requestId: stale.options.writingRequest!.requestId, messageId: 'old-result', associatedImages: [
                { ordinal: 3, label: 'old.png', ref: { assetId: 'old-png', contentHash: 'a'.repeat(64) } },
            ] };
        stale.options.onEvent?.(kind === 'artifact' ? { ...shared, kind: 'writing-artifact', body: 'old body', explanation: '' }
            : { ...shared, kind: 'writing-recovery', rawText: 'old raw', reason: 'incomplete' });
        stale.resolve();
        for (let i = 0; i < 8; i++) await flushPromises();
        expect(await store.getTurns('stale-writing')).toEqual([
            expect.objectContaining({ assistant: expect.objectContaining({
                agentExecution: expect.objectContaining({ state: 'running' }),
            }) }),
        ]);
        expect(await versions.list('stale-writing')).toEqual([]);
    });

    it.each([false, true])('requires an explicit body selection and records actual edits: %s', async (edited) => {
        const commit = jest.fn(async (_text: string, _origin: WritingVersion['origin'], _confirmed?: boolean) => ({ id: 'recovered' } as WritingVersion));
        const root = new MockElement('div');
        const modal = new WritingRecoveryModal({} as never, { requestId: 'request', rawText: 'prefix BODY suffix', reason: 'incomplete' },
            commit, { versions: {} as WritingVersionService });
        modal.contentEl = root as unknown as HTMLElement;
        modal.onOpen();
        const areas = walkAll(root, (element) => element.tagName === 'textarea');
        const buttons = walkAll(root, (element) => element.tagName === 'button');
        buttons[1].click();
        await flushPromises();
        expect(commit).not.toHaveBeenCalled();
        Object.assign(areas[0], { selectionStart: 7, selectionEnd: 11 });
        buttons[0].click();
        if (edited) areas[1].value = 'MY BODY';
        buttons[1].click();
        await flushPromises();
        expect(commit).toHaveBeenCalledWith(edited ? 'MY BODY' : 'BODY', edited ? 'user_edited' : 'ai_generated', undefined);
    });

    it.each([false, true])('confirms incomplete source recovery without changing actual edit provenance: %s', async (edited) => {
        const commit = jest.fn(async (_text: string, _origin: WritingVersion['origin'], _confirmed?: boolean) => ({ id: 'recovered' } as WritingVersion));
        const root = new MockElement('div');
        const modal = new WritingRecoveryModal({} as never, { requestId: 'request', rawText: 'prefix BODY suffix', reason: 'incomplete' },
            commit, { versions: {} as WritingVersionService }, true);
        modal.contentEl = root as unknown as HTMLElement;
        modal.onOpen();
        const areas = walkAll(root, (element) => element.tagName === 'textarea');
        const buttons = walkAll(root, (element) => element.tagName === 'button');
        await buttons[1].click();
        expect(commit).not.toHaveBeenCalled();
        Object.assign(areas[0], { selectionStart: 7, selectionEnd: 11 });
        buttons[0].click();
        if (edited) areas[1].value = 'MY BODY';
        expect(commit).not.toHaveBeenCalled();
        await buttons[1].click();
        expect(commit).toHaveBeenCalledWith(edited ? 'MY BODY' : 'BODY', edited ? 'user_edited' : 'ai_generated', true);
        modal.onClose();
    });

    it('prepares all version images by default and releases a preview that completes after close', async () => {
        let resolvePrepare!: (prepared: PreparedWritingSave) => void;
        const prepare = jest.fn((_input: Parameters<WritingSaveAction['prepare']>[0]) => new Promise<PreparedWritingSave>((resolve) => { resolvePrepare = resolve; }));
        const execute = jest.fn();
        const save = { prepare, execute, listReceipts: async () => [] } as unknown as WritingSaveAction;
        const root = new MockElement('div');
        const images = [1, 2].map((ordinal) => ({ ordinal, label: `image-${ordinal}.png`, ref: { assetId: `asset-${ordinal}`, contentHash: 'a'.repeat(64) } }));
        const modal = new WritingSaveModal({} as never, save, { id: 'version', text: 'Exact body', associatedImages: images } as WritingVersion);
        modal.contentEl = root as unknown as HTMLElement;
        modal.onOpen();
        const preview = walkAll(root, (element) => element.tagName === 'button').at(-1)!;
        preview.click();
        expect(prepare.mock.calls[0][0].images).toEqual(images);
        expect(execute).not.toHaveBeenCalled();
        modal.onClose();
        expect(prepare.mock.calls[0][0].signal?.aborted).toBe(true);
        const release = jest.fn();
        resolvePrepare({ release } as unknown as PreparedWritingSave);
        await flushPromises();
        expect(release).toHaveBeenCalledTimes(1);
        expect(execute).not.toHaveBeenCalled();
    });

    it('keeps review-and-resume beside an incomplete save and retries the same operation', async () => {
        const receipt = { operationId: 'save-existing', targetNotePath: 'Chosen.md', attachments: [], state: 'partial' };
        const prepare = jest.fn(async () => ({ operationId: receipt.operationId, receipt, previewMarkdown: 'Exact body', release: jest.fn() }));
        const execute = jest.fn(async () => receipt);
        const retry = jest.fn(async (_operationId: string, _options?: { signal?: AbortSignal }) => ({ ...receipt, state: 'completed' }));
        const save = { prepare, execute, retry, listReceipts: async () => [] } as unknown as WritingSaveAction;
        const root = new MockElement('div');
        const modal = new WritingSaveModal({ vault: { getAbstractFileByPath: () => null } } as unknown as App,
            save, { id: 'version', text: 'Exact body', associatedImages: [] } as unknown as WritingVersion);
        modal.contentEl = root as unknown as HTMLElement; modal.onOpen();
        getButtonByText(root, 'Preview saving').click(); await flushPromises();
        getButtonByText(root, 'Save this exact selection').click(); await flushPromises();
        getButtonByText(root, 'Review and resume this save').click(); await flushPromises();
        expect(retry).toHaveBeenCalledWith('save-existing', expect.objectContaining({ signal: expect.any(AbortSignal) }));
        expect(getButtonsByText(root, 'Review and resume this save')).toHaveLength(0);
        expect(prepare).toHaveBeenCalledTimes(1);
        modal.onClose();
    });

    it('shows exact reference samples separately, refreshes without losing edits, and cancels stale reads', async () => {
        const first = { id: 'first', conversationId: 'chat', text: 'Exact body', explanation: 'Separate explanation',
            requestId: 'request', messageId: 'message', textHash: 'a'.repeat(64), turnIndex: 0, createdAt: 0,
            origin: 'ai_generated', referenceScope: 'request', associatedImages: [],
            backgroundSourceRefs: [{ path: 'Travel.md', heading: 'Day one' }], styleRevisionIds: ['style-1'] } as WritingVersion;
        const second = { ...first, id: 'second', text: 'Second body', styleRevisionIds: ['missing'] };
        const references = [{ revisionId: 'style-1', exactText: '  Exact sample\nwith spacing  ',
            scene: { writingTask: 'copywriting', purpose: 'social_share', audience: 'friends', domain: 'travel' }, isCurrent: () => true }];
        const read = jest.fn(async (_ids: readonly string[], _signal?: AbortSignal) => references);
        let changed: () => void = () => undefined;
        const unsubscribe = jest.fn();
        const root = new MockElement('div');
        const modal = new WritingVersionModal({} as never, {
            versions: { get: async (id: string) => id === 'first' ? first : second, list: async () => [first, second],
                edit: jest.fn(async (_id, text) => ({ ...first, text })) } as unknown as WritingVersionService,
            readStyleReferences: read, onReferencesChanged: (listener) => { changed = listener; return unsubscribe; },
        }, first.id);
        modal.contentEl = root as unknown as HTMLElement; modal.onOpen(); await flushPromises();
        const material = walkAll(root, (el) => el.tagName === 'details')[0] as unknown as HTMLDetailsElement;
        material.open = true; material.ontoggle?.({} as ToggleEvent); await flushPromises();
        expect(walkAll(root, (el) => el.tagName === 'h3').map((el) => el.textContent))
            .toEqual(['Associated images (0)', 'Background sources (1)', 'Style samples (1)']);
        expect(walk(root, (el) => el.tagName === 'pre')?.textContent).toBe(references[0].exactText);
        expect(walk(root, (el) => el.textContent === 'Travel.md › Day one')).not.toBeNull();
        const editor = walk(root, (el) => el.tagName === 'textarea')!; editor.value = 'Unsaved edit';
        walk(root, (el) => el.tagName === 'button' && el.textContent === 'Copy writing')!.click();
        await flushPromises();
        expect(navigator.clipboard.writeText).toHaveBeenCalledWith('Unsaved edit');
        let finish!: (value: typeof references) => void;
        read.mockImplementationOnce(async () => new Promise((resolve) => { finish = resolve; }));
        changed(); expect(walk(root, (el) => el.tagName === 'pre')).toBeNull();
        expect(editor.value).toBe('Unsaved edit');
        const picker = walk(root, (el) => el.tagName === 'select')! as unknown as HTMLSelectElement;
        picker.value = 'second'; picker.onchange?.({} as Event); await flushPromises();
        expect(read.mock.calls[1][1]?.aborted).toBe(true);
        finish(references); await flushPromises();
        expect(walk(root, (el) => el.tagName === 'pre')).toBeNull();
        expect(walk(root, (el) => el.tagName === 'textarea')?.value).toBe('Second body');
        const nextDetails = walkAll(root, (el) => el.tagName === 'details')[0] as unknown as HTMLDetailsElement;
        nextDetails.open = true; nextDetails.ontoggle?.({} as ToggleEvent); await flushPromises();
        expect(walk(root, (el) => el.textContent.includes('Reference unavailable'))).not.toBeNull();
        expect(walk(root, (el) => el.tagName === 'pre')).toBeNull();
        modal.onClose(); expect(unsubscribe).toHaveBeenCalledTimes(2);
        expect(read.mock.calls[2][1]?.aborted).toBe(true);
    });

    it.each(['legacy_memory', 'governance_unavailable'] as const)('keeps the style choice and explains its Memory blocker: %s', async (code) => {
        const remember = jest.fn(async () => { throw new WritingStyleUnavailableError(code); });
        const root = new MockElement('div');
        const version = { id: 'version', text: 'Exact text', scene: {
            writingTask: 'copywriting', purpose: 'social_share', audience: 'friends', domain: 'travel',
        } } as WritingVersion;
        const modal = new WritingStyleModal({} as never, version, remember);
        modal.contentEl = root as unknown as HTMLElement;
        modal.onOpen();
        const accept = walkAll(root, (element) => element.tagName === 'button')[0];
        accept.click();
        await flushPromises();
        expect(remember).toHaveBeenCalledTimes(1);
        expect(accept.disabled).toBe(false);
        expect(walk(root, (element) => element.getAttribute('role') === 'status')?.textContent)
            .toContain(code === 'legacy_memory' ? 'older compatibility mode' : 'not ready');
        expect(walk(root, (element) => element.tagName === 'pre')?.textContent).toBe('Exact text');
        expect(walkAll(root, (element) => element.tagName === 'input')).toHaveLength(4);
        modal.onClose();
    });

    it('protects image-only and pending drafts from Pagelet and external prefills', async () => {
        const { view } = createView();
        await view.onOpen();
        const draft = (view as unknown as { composerDraft: ComposerDraft<MessageImage> }).composerDraft;
        const handle = draft.beginImport('photo.jpg');
        await expect(view.preparePageletHandoff(createPageletHandoffContext())).resolves.toEqual({ status: 'draft-conflict' });
        expect(view.prefillComposer('unrelated save suggestion')).toBe(false);
        draft.completeImport(handle, { ref: { assetId: 'asset-1', contentHash: 'a'.repeat(64) }, label: 'photo.jpg', ordinal: 1 });
        await expect(view.preparePageletHandoff(createPageletHandoffContext())).resolves.toEqual({ status: 'draft-conflict' });
        await view.onClose();
        expect(draft.hasDraft('')).toBe(false);
    });

    function attachDisclosureService(context: ReturnType<typeof createView>, store: MemoryChatHistoryStore) {
        Object.assign(context.app.vault, { on: jest.fn(), offref: jest.fn() });
        const service = new ImageAssetService(context.app as unknown as App, store, {
            processor: { process: jest.fn(async () => { throw new Error('unused'); }), dispose: async () => undefined },
        });
        Object.assign(context.plugin, { imageAssetService: service });
        const ref = { assetId: 'disclosure-image', contentHash: 'a'.repeat(64) };
        jest.spyOn(service, 'resolveVariant').mockResolvedValue({ blob: new Blob(['preview']), mime: 'image/jpeg',
            width: 1, height: 1, persistent: false, release: () => undefined });
        return { service, ref };
    }

    it.each(['heic-unsupported', 'image_assets:heic_unsupported'])(
        'explains unsupported HEIC import and retains the text draft: %s', async (code) => {
            const context = createView();
            const { service } = attachDisclosureService(context, new MemoryChatHistoryStore());
            const importFile = jest.spyOn(service, 'importFile').mockRejectedValue(new Error(code));
            try {
                await context.view.onOpen();
                const editor = getTextArea(context.containerEl);
                editor.value = 'Keep my caption';
                editor.dispatchEvent('paste', { clipboardData: { files: [
                    new File(['heic'], 'photo.heic', { type: 'image/heic' }),
                ] }, preventDefault: jest.fn() });
                for (let i = 0; i < 5; i++) await flushPromises();
                expect(importFile).toHaveBeenCalledWith(expect.any(File), expect.objectContaining({ acquisition: 'original_file' }));
                expect(editor.value).toBe('Keep my caption');
                expect(allText(getElementByClass(context.containerEl, 'pa-chat-image-draft'))).toContain('Convert the image to JPEG');
                expect(service.resolveVariant).not.toHaveBeenCalled();
            } finally { await context.view.onClose(); await service.dispose(); }
        });

    it('renders pasted images once inside the composer and opens local details before original access', async () => {
        const context = createView();
        const { service, ref } = attachDisclosureService(context, new MemoryChatHistoryStore());
        const importFile = jest.spyOn(service, 'importFile').mockImplementation(async (file) => ({
            ref: { ...ref, assetId: file.name.replace('.', '_') }, asset: { acquisition: 'unverified_import' },
        }) as Awaited<ReturnType<ImageAssetService['importFile']>>);
        const readOriginal = jest.spyOn(service, 'readOriginal');
        const detailRoot = new MockElement('div');
        let detail: ImageAttachmentDetailModal | undefined;
        const open = jest.spyOn(ImageAttachmentDetailModal.prototype, 'open').mockImplementation(function (this: ImageAttachmentDetailModal) {
            detail = this;
            this.contentEl = detailRoot as unknown as HTMLElement;
            this.onOpen();
        });
        const close = jest.spyOn(ImageAttachmentDetailModal.prototype, 'close').mockImplementation(function (this: ImageAttachmentDetailModal) { this.onClose(); });
        try {
            await context.view.onOpen();
            const editor = getTextArea(context.containerEl);
            const preventDefault = jest.fn();
            editor.dispatchEvent('paste', { clipboardData: { files: [
                new File(['a'], 'first.png', { type: 'image/png' }),
                new File(['b'], 'second.png', { type: 'image/png' }),
            ] }, preventDefault });
            expect(preventDefault).toHaveBeenCalledTimes(1);
            const draftEl = getElementByClass(context.containerEl, 'pa-chat-image-draft');
            expect(draftEl.parentElement).toBe(getElementByClass(context.containerEl, 'pa-chat-composer-row'));
            expect(draftEl.parentElement?.children[0]).toBe(draftEl);
            expect(getElementByClass(context.containerEl, 'send-button-visible').disabled).toBe(true);
            for (let i = 0; i < 6; i++) await flushPromises();
            const entries = walkAll(draftEl, (element) => element.classList.contains('pa-chat-image-draft__item'));
            expect(entries).toHaveLength(2);
            expect(entries.map((entry) => entry.getAttribute('data-status'))).toEqual(['ready', 'ready']);
            expect(walkAll(draftEl, (element) => element.tagName === 'img')).toHaveLength(2);
            expect(walkAll(draftEl, (element) => element.tagName === 'button')).toHaveLength(4);
            expect(walk(draftEl, (element) => element.classList.contains('pa-chat-images'))).toBeNull();
            expect(allText(draftEl)).not.toContain('original format');
            expect(getButtonsByText(context.containerEl, 'Add original from Files')).toHaveLength(0);
            expect(importFile.mock.calls.map((call) => call[1]?.acquisition)).toEqual(['original_file', 'original_file']);
            expect(getElementByClass(context.containerEl, 'send-button-visible').disabled).toBe(false);
            getElementByClass(entries[0], 'pa-chat-image-draft__preview').click();
            await flushPromises();
            expect(open).toHaveBeenCalledTimes(1);
            expect(detail).toBeDefined();
            expect(readOriginal).not.toHaveBeenCalled();
            expect(allText(detailRoot)).toContain('first.png');
            expect(allText(detailRoot)).not.toContain('original format is unverified');
            editor.value = 'Continue editing';
            const documentWithFocus = { activeElement: null as MockElement | null };
            Object.defineProperty(globalThis, 'document', { configurable: true, value: withMockDomHelpers(documentWithFocus) });
            const remove = getElementByClass(entries[0], 'pa-chat-image-draft__remove');
            remove.focus();
            remove.click();
            expect(documentWithFocus.activeElement).toBe(editor);
            expect(editor.value).toBe('Continue editing');
            expect(close).toHaveBeenCalledTimes(1);
            expect(walkAll(draftEl, (element) => element.classList.contains('pa-chat-image-draft__item'))).toHaveLength(1);
        } finally {
            await context.view.onClose();
            await service.dispose();
            open.mockRestore(); close.mockRestore(); readOriginal.mockRestore(); importFile.mockRestore();
        }
    });

    it('explains an unavailable historical HEIC preview while retaining original access', async () => {
        const context = createView();
        const { service, ref } = attachDisclosureService(context, new MemoryChatHistoryStore());
        jest.mocked(service.resolveVariant).mockRejectedValue(new Error('heic-unsupported'));
        const root = new MockElement('div');
        const modal = new ImageAttachmentDetailModal(context.app as unknown as App,
            { ref, ordinal: 1, label: 'historical.heic' }, service);
        modal.contentEl = root as unknown as HTMLElement;
        try {
            modal.onOpen(); await flushPromises();
            expect(allText(root)).toContain('Convert the image to JPEG');
            expect(getElementByClass(root, 'pa-chat-image__preview').disabled).toBe(false);
            expect(allText(root)).not.toContain('original format is unverified');
        } finally { modal.onClose(); await service.dispose(); }
    });

    it.each(['success', 'source_missing', 'open_failed'] as const)(
        'closes image details only after its original opens and preserves recovery on failure: %s', async (outcome) => {
            const root = new MockElement('div');
            const image = { ref: { assetId: 'detail-image', contentHash: 'a'.repeat(64) }, ordinal: 1, label: 'source.png' };
            const release = jest.fn();
            const readOriginal = jest.fn(async (..._args: Parameters<ImageAssetService['readOriginal']>) => {
                if (outcome === 'source_missing') throw new Error('source_missing');
                return { asset: { originalPath: 'originals/source.png' } };
            });
            const service = {
                resolveVariant: jest.fn(async () => ({ blob: new Blob(['preview']), width: 1, height: 1, release })),
                readOriginal,
            } as unknown as ImageAssetService;
            let finishOpen!: () => void;
            const openLinkText = jest.fn(async (..._args: Parameters<App['workspace']['openLinkText']>) => {
                if (outcome === 'open_failed') throw new Error('workspace unavailable');
                return new Promise<void>((resolve) => { finishOpen = resolve; });
            });
            const modal = new ImageAttachmentDetailModal({ workspace: { openLinkText } } as unknown as App, image, service);
            modal.contentEl = root as unknown as HTMLElement;
            const close = jest.spyOn(modal, 'close').mockImplementation(() => modal.onClose());
            const revokeUrl = jest.spyOn(URL, 'revokeObjectURL');
            try {
                modal.onOpen();
                await flushPromises();
                const preview = getElementByClass(root, 'pa-chat-image__preview');
                preview.click();
                await flushPromises();
                expect(readOriginal).toHaveBeenCalledWith(image.ref, 'preview');
                expect(close).not.toHaveBeenCalled();
                expect(release).not.toHaveBeenCalled();
                if (outcome === 'success') {
                    expect(openLinkText).toHaveBeenCalledWith('originals/source.png', '', false);
                    finishOpen();
                    await flushPromises();
                    expect(close).toHaveBeenCalledTimes(1);
                    expect(root.children).toHaveLength(0);
                    expect(release).toHaveBeenCalledTimes(1);
                    expect(revokeUrl).toHaveBeenCalledTimes(1);
                } else {
                    expect(openLinkText).toHaveBeenCalledTimes(outcome === 'source_missing' ? 0 : 1);
                    expect(getElementByClass(root, 'pa-chat-image__status').textContent).toContain('Original unavailable');
                    expect(getButtonByText(root, 'Locate the original').hidden).toBe(false);
                    expect(root.children.length).toBeGreaterThan(0);
                }
                modal.onClose();
                expect(release).toHaveBeenCalledTimes(1);
                expect(revokeUrl).toHaveBeenCalledTimes(1);
            } finally {
                modal.onClose();
                close.mockRestore(); revokeUrl.mockRestore();
            }
        },
    );

    it('keeps a failed pasted image visible and removable while blocking send', async () => {
        const context = createView();
        const { service } = attachDisclosureService(context, new MemoryChatHistoryStore());
        const importFile = jest.spyOn(service, 'importFile').mockRejectedValue(new Error('cannot preserve image'));
        try {
            await context.view.onOpen();
            const editor = getTextArea(context.containerEl);
            editor.value = 'Keep this text';
            editor.dispatchEvent('paste', { clipboardData: { files: [new File(['a'], 'broken.png', { type: 'image/png' })] }, preventDefault: jest.fn() });
            let entry = getElementByClass(context.containerEl, 'pa-chat-image-draft__item');
            expect(entry.getAttribute('data-status')).toBe('processing');
            expect(getElementByClass(entry, 'pa-chat-image-draft__status').textContent).toBeTruthy();
            expect(getElementByClass(context.containerEl, 'send-button-visible').disabled).toBe(true);
            for (let i = 0; i < 4; i++) await flushPromises();
            entry = getElementByClass(context.containerEl, 'pa-chat-image-draft__item');
            expect(entry.getAttribute('data-status')).toBe('error');
            const status = getElementByClass(entry, 'pa-chat-image-draft__status');
            expect(status.getAttribute('role')).toBe('status');
            expect(status.textContent).toContain('add it again');
            expect(getElementByClass(context.containerEl, 'send-button-visible').disabled).toBe(true);
            expect(getElementByClass(entry, 'pa-chat-image-draft__preview').disabled).toBe(true);
            getElementByClass(entry, 'pa-chat-image-draft__remove').click();
            expect(getElementByClass(context.containerEl, 'pa-chat-image-draft').hidden).toBe(true);
            expect(getElementByClass(context.containerEl, 'send-button-visible').disabled).toBe(false);
            expect(editor.value).toBe('Keep this text');
            expect(mockStreamLLM).not.toHaveBeenCalled();
        } finally {
            await context.view.onClose();
            await service.dispose();
            importFile.mockRestore();
        }
    });

    it.each(['ready', 'error'] as const)(
        'reveals new image imports and failures while preserving ordinary draft scrolling: %s', async (outcome) => {
            const context = createView();
            const { service, ref } = attachDisclosureService(context, new MemoryChatHistoryStore());
            const sourceOpen = jest.spyOn(ImageSourcePickerModal.prototype, 'open').mockImplementation(function (this: ImageSourcePickerModal) {
                this.contentEl = new MockElement('div') as unknown as HTMLElement;
                this.onOpen();
                getButtonByText(this.contentEl as unknown as MockElement, 'From Files').click();
            });
            type Imported = Awaited<ReturnType<ImageAssetService['importFile']>>;
            const imported = { ref, asset: { acquisition: 'original_file' } } as Imported;
            let finishImport!: (value: Imported) => void;
            let failImport!: (reason: Error) => void;
            const importFile = jest.spyOn(service, 'importFile').mockImplementation(async (file) => {
                if (file.name === 'eighth.png') {
                    return new Promise<Imported>((resolve, reject) => { finishImport = resolve; failImport = reject; });
                }
                return imported;
            });
            const originalBounds = MockElement.prototype.getBoundingClientRect;
            const bounds = jest.spyOn(MockElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: MockElement) {
                if (this.classList.contains('pa-chat-image-draft__item') && this.parentElement) {
                    const index = this.parentElement.children.indexOf(this);
                    const width = this.getAttribute('data-status') === 'error' ? 248 : 84;
                    const left = index * 92 - this.parentElement.scrollLeft;
                    return { left, right: left + width, top: 0, bottom: 84, width, height: 84 };
                }
                return originalBounds.call(this);
            });
            try {
                await context.view.onOpen();
                const editor = getTextArea(context.containerEl);
                const draftEl = getElementByClass(context.containerEl, 'pa-chat-image-draft');
                draftEl.clientWidth = 300;
                const originalEmpty = draftEl.empty.bind(draftEl);
                jest.spyOn(draftEl, 'empty').mockImplementation(() => {
                    originalEmpty();
                    // Browsers clamp scrollLeft when the entire strip is temporarily emptied.
                    draftEl.scrollLeft = 0;
                });
                editor.dispatchEvent('paste', { clipboardData: { files: Array.from({ length: 7 }, (_, index) =>
                    new File(['image'], `${index}.png`, { type: 'image/png' })) }, preventDefault: jest.fn() });
                for (let i = 0; i < 6; i++) await flushPromises();
                expect(draftEl.children).toHaveLength(7);
                draftEl.scrollLeft = 190;
                draftEl.scrollTop = 37;
                const documentWithFocus = { activeElement: editor as MockElement | null };
                Object.defineProperty(globalThis, 'document', { configurable: true, value: withMockDomHelpers(documentWithFocus) });
                getButtonByClass(context.containerEl, 'pa-chat-add-images').click();
                const picker = walkAll(context.containerEl, (element) => element.getAttribute('type') === 'file')[1];
                Object.assign(picker, { files: [new File(['invalid'], 'eighth.png', { type: 'image/png' })] });
                (picker as unknown as { onchange: () => void }).onchange();
                await flushPromises();
                expect(draftEl.children).toHaveLength(8);
                expect(draftEl.children[7].getBoundingClientRect().right).toBeLessThanOrEqual(300);
                expect(draftEl.children[7].getBoundingClientRect().left).toBeGreaterThanOrEqual(0);
                // The user may browse older images while this import is pending.
                draftEl.scrollLeft = 200;
                if (outcome === 'error') failImport(new Error('invalid PNG'));
                else finishImport(imported);
                for (let i = 0; i < 4; i++) await flushPromises();
                expect(draftEl.children[7].getAttribute('data-status')).toBe(outcome);
                if (outcome === 'error') {
                    expect(draftEl.children[7].getBoundingClientRect().right).toBeLessThanOrEqual(300);
                    expect(draftEl.children[7].getBoundingClientRect().left).toBeGreaterThanOrEqual(0);
                    expect(getElementByClass(context.containerEl, 'send-button-visible').disabled).toBe(true);
                } else expect(draftEl.scrollLeft).toBe(200);
                expect(draftEl.scrollTop).toBe(37);
                expect(documentWithFocus.activeElement).toBe(editor);
            } finally {
                await context.view.onClose();
                await service.dispose();
                bounds.mockRestore(); importFile.mockRestore(); sourceOpen.mockRestore();
            }
        },
    );

    it.each(['keep', 'remove', 'close'] as const)(
        'reveals a remaining early batch failure after later imports finish, excluding removed or closed drafts: %s', async (disposition) => {
            const context = createView();
            const { service, ref } = attachDisclosureService(context, new MemoryChatHistoryStore());
            type Imported = Awaited<ReturnType<ImageAssetService['importFile']>>;
            const imported = { ref, asset: { acquisition: 'original_file' } } as Imported;
            let finishLastImport!: (value: Imported) => void;
            const importFile = jest.spyOn(service, 'importFile').mockImplementation(async (file) => {
                if (file.name === '0.png') throw new Error('invalid PNG');
                if (file.name === '7.png') return new Promise<Imported>((resolve) => { finishLastImport = resolve; });
                return imported;
            });
            const originalBounds = MockElement.prototype.getBoundingClientRect;
            const bounds = jest.spyOn(MockElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: MockElement) {
                if (this.classList.contains('pa-chat-image-draft__item') && this.parentElement) {
                    const index = this.parentElement.children.indexOf(this);
                    const widthOf = (item: MockElement) => item.getAttribute('data-status') === 'error' ? 248 : 84;
                    const offset = this.parentElement.children.slice(0, index).reduce((left, item) => left + widthOf(item) + 8, 0);
                    const left = offset - this.parentElement.scrollLeft;
                    const width = widthOf(this);
                    return { left, right: left + width, top: 0, bottom: 84, width, height: 84 };
                }
                return originalBounds.call(this);
            });
            try {
                await context.view.onOpen();
                const editor = getTextArea(context.containerEl);
                const draftEl = getElementByClass(context.containerEl, 'pa-chat-image-draft');
                draftEl.clientWidth = 300;
                const documentWithFocus = { activeElement: editor as MockElement | null };
                Object.defineProperty(globalThis, 'document', { configurable: true, value: withMockDomHelpers(documentWithFocus) });
                editor.dispatchEvent('paste', { clipboardData: { files: Array.from({ length: 8 }, (_, index) =>
                    new File(['image'], `${index}.png`, { type: 'image/png' })) }, preventDefault: jest.fn() });
                for (let i = 0; i < 6; i++) await flushPromises();
                expect(draftEl.children).toHaveLength(8);
                expect(draftEl.children[0].getAttribute('data-status')).toBe('error');
                expect(draftEl.children[7].getAttribute('data-status')).toBe('processing');
                expect(draftEl.children[0].getBoundingClientRect().right).toBeLessThan(0);
                const draft = (context.view as unknown as { composerDraft: ComposerDraft<MessageImage> }).composerDraft;
                if (disposition === 'remove') getElementByClass(draftEl.children[0], 'pa-chat-image-draft__remove').click();
                if (disposition === 'close') await context.view.onClose();
                draftEl.scrollLeft = 200;
                finishLastImport(imported);
                for (let i = 0; i < 4; i++) await flushPromises();
                if (disposition === 'keep') {
                    expect(draftEl.children[0].getBoundingClientRect().left).toBeGreaterThanOrEqual(0);
                    expect(draftEl.children[0].getBoundingClientRect().right).toBeLessThanOrEqual(300);
                    expect(getElementByClass(context.containerEl, 'send-button-visible').disabled).toBe(true);
                    expect(draftEl.children.slice(1).every((entry) => entry.getAttribute('data-status') === 'ready')).toBe(true);
                } else {
                    expect(draftEl.scrollLeft).toBe(200);
                    expect(draft.snapshot('').images.some((entry) => entry.status === 'error')).toBe(false);
                }
                if (disposition !== 'close') expect(documentWithFocus.activeElement).toBe(editor);
            } finally {
                await context.view.onClose();
                await service.dispose();
                bounds.mockRestore(); importFile.mockRestore();
            }
        },
    );

    it('releases a pasted thumbnail lease that arrives after its item is removed', async () => {
        const context = createView();
        const { service, ref } = attachDisclosureService(context, new MemoryChatHistoryStore());
        const importFile = jest.spyOn(service, 'importFile').mockResolvedValue({
            ref, asset: { acquisition: 'original_file' },
        } as Awaited<ReturnType<ImageAssetService['importFile']>>);
        type Lease = Awaited<ReturnType<ImageAssetService['resolveVariant']>>;
        let finishPreview!: (lease: Lease) => void;
        let previewSignal: AbortSignal | undefined;
        const preparationRelease = jest.fn();
        const thumbnailRelease = jest.fn();
        const lease = { blob: new Blob(['preview']), mime: 'image/jpeg', width: 1, height: 1, persistent: false, release: preparationRelease };
        jest.spyOn(service, 'resolveVariant').mockReset()
            .mockResolvedValueOnce(lease)
            .mockImplementationOnce((_ref, _purpose, options) => {
                previewSignal = options?.signal;
                return new Promise<Lease>((resolve) => { finishPreview = resolve; });
            });
        const createUrl = jest.spyOn(URL, 'createObjectURL');
        try {
            await context.view.onOpen();
            getTextArea(context.containerEl).dispatchEvent('paste', {
                clipboardData: { files: [new File(['a'], 'late.png', { type: 'image/png' })] }, preventDefault: jest.fn(),
            });
            for (let i = 0; i < 4; i++) await flushPromises();
            expect(preparationRelease).toHaveBeenCalledTimes(1);
            getElementByClass(context.containerEl, 'pa-chat-image-draft__remove').click();
            expect(previewSignal?.aborted).toBe(true);
            finishPreview({ ...lease, release: thumbnailRelease });
            await flushPromises();
            expect(thumbnailRelease).toHaveBeenCalledTimes(1);
            expect(createUrl).not.toHaveBeenCalled();
            expect(getElementByClass(context.containerEl, 'pa-chat-image-draft').children).toHaveLength(0);
            await context.view.onClose();
            expect(thumbnailRelease).toHaveBeenCalledTimes(1);
        } finally {
            await context.view.onClose();
            await service.dispose();
            createUrl.mockRestore(); importFile.mockRestore();
        }
    });

    it.each([false, true])('offers device-appropriate image sources and ignores a cancelled choice (mobile: %s)', (mobile) => {
        const wasMobile = Platform.isMobileApp;
        Object.assign(Platform, { isMobileApp: mobile });
        try {
            const choose = jest.fn();
            const modal = new ImageSourcePickerModal({} as App, choose);
            const root = new MockElement('div');
            modal.contentEl = root as unknown as HTMLElement;
            modal.onOpen();
            const choices = walkAll(root, el => el.tagName === 'button');
            expect(choices.map(button => button.textContent)).toEqual(mobile
                ? ['Choose photos', 'From Files', 'From vault'] : ['From Files', 'From vault']);
            modal.onClose();
            choices[0].click();
            expect(choose).not.toHaveBeenCalled();
        } finally { Object.assign(Platform, { isMobileApp: wasMobile }); }
    });

    it.each(['Choose photos', 'From Files', 'From vault'])('routes the single image button through %s', async (source) => {
        const wasMobile = Platform.isMobileApp;
        Object.assign(Platform, { isMobileApp: true });
        const context = createView();
        Object.assign(context.plugin, { imageAssetService: {} });
        let picker: ImageSourcePickerModal | undefined;
        const sourceOpen = jest.spyOn(ImageSourcePickerModal.prototype, 'open').mockImplementation(function (this: ImageSourcePickerModal) {
            picker = this; this.contentEl = new MockElement('div') as unknown as HTMLElement; this.onOpen();
        });
        const vaultOpen = jest.spyOn(VaultImagePickerModal.prototype, 'open').mockImplementation(() => undefined);
        try {
            await context.view.onOpen();
            const inputs = walkAll(context.containerEl, element => element.getAttribute('type') === 'file');
            const photosClick = jest.spyOn(inputs[0], 'click');
            const filesClick = jest.spyOn(inputs[1], 'click');
            getButtonByClass(context.containerEl, 'pa-chat-add-images').click();
            expect(photosClick).not.toHaveBeenCalled(); expect(filesClick).not.toHaveBeenCalled();
            getButtonByText(picker!.contentEl as unknown as MockElement, source).click();
            expect(photosClick).toHaveBeenCalledTimes(source === 'Choose photos' ? 1 : 0);
            expect(filesClick).toHaveBeenCalledTimes(source === 'From Files' ? 1 : 0);
            expect(vaultOpen).toHaveBeenCalledTimes(source === 'From vault' ? 1 : 0);
            await context.view.onClose();
            getButtonByText(picker!.contentEl as unknown as MockElement, source).click();
            expect(photosClick).toHaveBeenCalledTimes(source === 'Choose photos' ? 1 : 0);
            expect(filesClick).toHaveBeenCalledTimes(source === 'From Files' ? 1 : 0);
            expect(vaultOpen).toHaveBeenCalledTimes(source === 'From vault' ? 1 : 0);
        } finally {
            sourceOpen.mockRestore(); vaultOpen.mockRestore();
            Object.assign(Platform, { isMobileApp: wasMobile });
            await context.view.onClose();
        }
    });

    it.each(['files', 'vault'] as const)('discloses before the first %s image and not on later imports or view/service reopen', async (firstEntry) => {
        const store = new MemoryChatHistoryStore();
        const providerNoticeRecords: Array<{ message: string; duration?: number }> = [];
        const contexts: Array<ReturnType<typeof createView>> = [];
        const services: ImageAssetService[] = [];
        let sourceChoice = 'From vault';
        const sourceOpen = jest.spyOn(ImageSourcePickerModal.prototype, 'open').mockImplementation(function (this: ImageSourcePickerModal) {
            this.contentEl = new MockElement('div') as unknown as HTMLElement;
            this.onOpen();
            getButtonByText(this.contentEl as unknown as MockElement, sourceChoice).click();
        });
        const originalOpen = jest.spyOn(VaultImagePickerModal.prototype, 'open').mockImplementation(function (this: VaultImagePickerModal) {
            this.contentEl = new MockElement('div') as unknown as HTMLElement;
            this.onOpen();
            getButtonByText(this.contentEl as unknown as MockElement, 'synthetic-source.png').click();
        });
        try {
            for (const [index, entry] of [firstEntry, firstEntry === 'files' ? 'vault' : 'files', 'files'].entries()) {
                const reopening = index !== 1;
                const context = reopening ? createView() : contexts.at(-1)!;
                let service = services.at(-1)!;
                if (reopening) {
                    contexts.push(context);
                    const attached = attachDisclosureService(context, store); service = attached.service; services.push(service);
                    const target = getChatNotificationTarget(context.plugin);
                    const originalNotify = target.notify;
                    target.notify = (message, duration) => {
                        const displayed = originalNotify(message, duration);
                        if (displayed) providerNoticeRecords.push({ message, duration });
                        return displayed;
                    };
                    const asset = { acquisition: 'original_file' } as Awaited<ReturnType<ImageAssetService['importFile']>>['asset'];
                    const assertDisclosed = () => {
                        expect(providerNoticeRecords).toHaveLength(1);
                        expect(providerNoticeRecords[0].duration).toBe(18000);
                        expect(providerNoticeRecords[0].message).toContain('does not hide visible text');
                        expect(providerNoticeRecords[0].message).toContain('Original files are kept unchanged');
                    };
                    jest.spyOn(service, 'importFile').mockImplementation(async () => { assertDisclosed(); return { ref: attached.ref, asset } as Awaited<ReturnType<ImageAssetService['importFile']>>; });
                    jest.spyOn(service, 'addVaultReference').mockImplementation(async () => { assertDisclosed(); return { ref: attached.ref, asset }; });
                    Object.assign(context.app.vault, { getFiles: () => [Object.assign(new TFile(), { path: 'synthetic-source.png', name: 'synthetic-source.png' })] });
                    await context.view.onOpen();
                }
                if (entry === 'files') {
                    sourceChoice = 'From Files';
                    getButtonByClass(context.containerEl, 'pa-chat-add-images').click();
                    const input = walkAll(context.containerEl, (element) => element.getAttribute('type') === 'file')[1];
                    Object.assign(input, { files: [{ name: 'synthetic-source.png' }] });
                    (input as unknown as { onchange: () => void }).onchange();
                } else {
                    sourceChoice = 'From vault';
                    getButtonByClass(context.containerEl, 'pa-chat-add-images').click();
                }
                for (let i = 0; i < 5; i++) await flushPromises();
                expect(providerNoticeRecords).toHaveLength(1);
                if (index === 0) {
                    expect(visibleChatNotificationByText(context.containerEl, 'AI provider receives')).not.toHaveLength(0);
                }
                expect(mockStreamLLM).not.toHaveBeenCalled();
                if (index === 1) { await context.view.onClose(); await service.dispose(); }
            }
        } finally {
            originalOpen.mockRestore();
            sourceOpen.mockRestore();
            for (const context of contexts) await context.view.onClose();
            for (const service of services) await service.dispose();
        }
    });

    it.each(['Choose photos', 'From Files'])('rejects stale/cancelled %s results and allows a fresh selection', async (source) => {
        const wasMobile = Platform.isMobileApp;
        Object.assign(Platform, { isMobileApp: true });
        const context = createView();
        const { service, ref } = attachDisclosureService(context, new MemoryChatHistoryStore());
        const importFile = jest.spyOn(service, 'importFile').mockResolvedValue({ ref,
            asset: { acquisition: source === 'Choose photos' ? 'unverified_import' : 'original_file' },
        } as Awaited<ReturnType<ImageAssetService['importFile']>>);
        const sourceOpen = jest.spyOn(ImageSourcePickerModal.prototype, 'open').mockImplementation(function (this: ImageSourcePickerModal) {
            this.contentEl = new MockElement('div') as unknown as HTMLElement; this.onOpen();
            getButtonByText(this.contentEl as unknown as MockElement, source).click();
        });
        try {
            await context.view.onOpen(); await flushPromises();
            const input = walkAll(context.containerEl, element => element.getAttribute('type') === 'file')[source === 'Choose photos' ? 0 : 1];
            const choose = () => getButtonByClass(context.containerEl, 'pa-chat-add-images').click();
            const deliver = () => {
                Object.assign(input, { files: [{ name: 'selected.png' }] });
                (input as unknown as { onchange: () => void }).onchange();
            };
            choose();
            (context.view as unknown as { composerDraft: ComposerDraft<MessageImage> }).composerDraft.clear();
            deliver(); await flushPromises();
            expect(importFile).not.toHaveBeenCalled();
            choose();
            input.dispatchEvent('cancel', { currentTarget: input });
            deliver(); await flushPromises();
            expect(importFile).not.toHaveBeenCalled();
            choose(); deliver();
            for (let i = 0; i < 5; i++) await flushPromises();
            expect(importFile).toHaveBeenCalledTimes(1);
            expect(importFile.mock.calls[0][1]?.acquisition).toBe('original_file');
            expect(getButtonsByText(context.containerEl, 'Add original from Files')).toHaveLength(0);
        } finally {
            sourceOpen.mockRestore(); Object.assign(Platform, { isMobileApp: wasMobile });
            await context.view.onClose(); await service.dispose();
        }
    });

    it('limits image management to imported files still in chat directories', async () => {
        const context = createView();
        const { service } = attachDisclosureService(context, new MemoryChatHistoryStore());
        const asset = { id: 'chat', originalPath: 'assets/pa-images/chat.jpg', importDirectory: 'assets/pa-images',
            source: 'imported', byteLength: 3, state: 'available', owners: [],
            originalHash: 'a'.repeat(64), detectedMime: 'image/jpeg', acquisition: 'original_file',
            anchorPath: 'PA Chat.md', anchorKind: 'logical_root', createdAt: 1 };
        jest.spyOn(service, 'listAssets').mockResolvedValue([
            asset,
            { ...asset, id: 'promoted', source: 'vault_reference', originalPath: 'assets/promoted.jpg' },
            { ...asset, id: 'external-move', originalPath: 'assets/relocated.jpg' },
            { ...asset, id: 'vault-reference', source: 'vault_reference', originalPath: 'assets/pa-images/referenced.jpg' },
        ] as Awaited<ReturnType<ImageAssetService['listAssets']>>);
        const modal = new ImageManagementModal(context.app as unknown as App, service);
        const root = new MockElement('div');
        modal.contentEl = root as unknown as HTMLElement;
        try {
            modal.onOpen(); await flushPromises();
            const rows = walkAll(root, (element) => element.classList.contains('pa-chat-image-management__item'));
            expect(rows).toHaveLength(1);
            expect(allText(rows[0])).toContain('assets/pa-images/chat.jpg');
            expect(allText(root)).not.toContain('assets/promoted.jpg');
            expect(allText(root)).not.toContain('assets/relocated.jpg');
            expect(allText(root)).not.toContain('assets/pa-images/referenced.jpg');
        } finally { modal.onClose(); await service.dispose(); }
    });

    it('makes provider disclosure readable again even when the image registry fails', async () => {
        const listAssets = jest.fn(async () => { throw new Error('storage unavailable'); });
        const images = { listAssets } as unknown as ImageAssetService;
        for (let attempt = 0; attempt < 2; attempt++) {
            const root = new MockElement('div'), modal = new ImageManagementModal({} as App, images);
            modal.contentEl = root as unknown as HTMLElement; modal.onOpen();
            await flushPromises();
            const help = walkAll(root, (element) => element.tagName === 'details')[0];
            expect(walk(help, (element) => element.tagName === 'summary')?.textContent).toBe('Images and your AI provider');
            const paragraphs = walkAll(help, (element) => element.tagName === 'p').map((element) => element.textContent).join('\n');
            expect(paragraphs).toContain('AI provider receives');
            expect(paragraphs).toContain('Convert HEIC to JPEG before adding it to PA');
            expect(walk(root, (element) => element.getAttribute('role') === 'status')?.textContent).toBeTruthy();
            modal.onClose();
        }
        expect(listAssets).toHaveBeenCalledTimes(2);
    });

    it('retries embedded image management after the first asset listing failure', async () => {
        const listAssets = jest.fn<() => Promise<never[]>>()
            .mockRejectedValueOnce(new Error('storage initializing'))
            .mockResolvedValue([]);
        const images = { listAssets } as unknown as ImageAssetService;
        const root = new MockElement('div');
        const dispose = mountImageManagementContent(root as unknown as HTMLElement, {} as App, images);

        await flushPromises();
        expect(listAssets).toHaveBeenCalledTimes(1);
        expect(getButtonsByText(root, 'Retry')).toHaveLength(1);

        getButtonsByText(root, 'Retry')[0].click();
        await flushPromises();

        expect(listAssets).toHaveBeenCalledTimes(2);
        expect(getButtonsByText(root, 'Retry')).toHaveLength(0);
        expect(getButtonsByText(root, 'Clear image previews and processed copies')).toHaveLength(1);
        dispose();
    });

    it.each([false, true])('discloses before old-history image reuse, without late notices or sends after close: %s', async (closeBeforeRead) => {
        const context = createView(), store = new MemoryChatHistoryStore();
        const { service, ref } = attachDisclosureService(context, store);
        let finishRead!: (value: null) => void;
        const read = new Promise<null>((resolve) => { finishRead = resolve; });
        jest.spyOn(store, 'getImageSetting').mockImplementationOnce(() => read);
        await context.view.onOpen();
        context.view.chatHistory = [{ role: 'user', content: 'Earlier image', images: [{ ref, ordinal: 1, label: 'prior.png' }] },
            { role: 'assistant', content: 'Earlier answer' }];
        context.view.prefillComposer('Look at that image again');
        getButtonByText(context.containerEl, 'Ask').click();
        await flushPromises();
        expect(mockStreamLLM).not.toHaveBeenCalled();
        if (closeBeforeRead) await context.view.onClose();
        finishRead(null);
        for (let i = 0; i < 4; i++) await flushPromises();
        const observed = visibleChatNotificationByText(context.containerEl, 'AI provider receives');
        expect(observed).toHaveLength(closeBeforeRead ? 0 : 1);
        if (closeBeforeRead) {
            expect(mockStreamLLM).not.toHaveBeenCalled();
            expect(await store.getImageSetting('provider-notice:v1')).toBeNull();
        } else {
            expect(mockStreamLLM).toHaveBeenCalledTimes(1);
            expect(streamCalls[0].chatHistory?.[0]).toMatchObject({ images: [{ ref }] });
            expect(await store.getImageSetting('provider-notice:v1')).toBe(true);
            streamCalls[0].resolve();
            await flushPromises();
            await context.view.onClose();
        }
        await service.dispose();
    });

    it('does not block an existing-image conversation text request when disclosure storage initialization fails', async () => {
        const context = createView(), store = new MemoryChatHistoryStore();
        const { service, ref } = attachDisclosureService(context, store);
        jest.spyOn(store, 'initialize').mockRejectedValue(new Error('storage unavailable'));
        const persist = jest.spyOn(store, 'setImageSetting');
        await context.view.onOpen();
        context.view.chatHistory = [{ role: 'user', content: 'Prior image', images: [{ ref, ordinal: 1, label: 'prior.png' }] },
            { role: 'assistant', content: 'Prior answer' }];
        context.view.prefillComposer('Summarize the earlier answer in one sentence');
        getButtonByText(context.containerEl, 'Ask').click();
        for (let i = 0; i < 4; i++) await flushPromises();
        expect(visibleChatNotificationByText(context.containerEl, 'AI provider receives')).toHaveLength(1);
        expect(persist).not.toHaveBeenCalled();
        expect(mockStreamLLM).toHaveBeenCalledTimes(1);
        expect(streamCalls[0].prompt).toBe('Summarize the earlier answer in one sentence');
        streamCalls[0].resolve(); await flushPromises();
        await context.view.onClose(); await service.dispose();
    });

    it('records a Pagelet image anchor even when the first turn has no images', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'anchored-conversation' });
        const { view, containerEl } = createView({ chatHistoryManager: manager });
        await view.onOpen();
        const handoff = createPageletHandoffContext();
        expect((await view.preparePageletHandoff(handoff)).status).toBe('prepared');
        getElementByClass(containerEl, 'send-button-visible').click();
        await flushPromises();
        streamCalls[0].onChunk('Answer about this note');
        streamCalls[0].resolve();
        for (let i = 0; i < 6; i++) await flushPromises();
        expect((await store.getConversation('anchored-conversation'))?.imageAnchor).toEqual({ path: handoff.anchor.path, kind: 'existing_note' });
        view.prefillComposer('continue');
        getElementByClass(containerEl, 'send-button-visible').click();
        await flushPromises();
        streamCalls[1].onChunk('Another answer');
        streamCalls[1].resolve();
        for (let i = 0; i < 6; i++) await flushPromises();
        expect((await store.getConversation('anchored-conversation'))?.imageAnchor).toEqual({ path: handoff.anchor.path, kind: 'existing_note' });
    });

    it.each([false, true])('offers direct original deletion only on Desktop: %s', async (desktop) => {
        const descriptor = Object.getOwnPropertyDescriptor(Platform, 'isDesktopApp');
        Object.defineProperty(Platform, 'isDesktopApp', { configurable: true, value: desktop });
        try {
            const clearCache = jest.fn(async () => undefined);
            const cleanupSelected = jest.fn();
            const images = { listAssets: async () => [{ source: 'imported', state: 'available', owners: [],
                originalPath: 'attachments/pa-images/synthetic.png', importDirectory: 'attachments/pa-images', byteLength: 200, id: 'asset' }],
                clearCache, cleanupSelected } as unknown as ImageAssetService;
            const modal = new ImageManagementModal({} as never, images);
            const root = new MockElement('div');
            modal.contentEl = root as unknown as HTMLElement;
            modal.onOpen();
            await flushPromises();
            expect(getButtonsByClass(root, 'mod-warning')).toHaveLength(desktop ? 1 : 0);
            expect(walkAll(root, (element) => element.getAttribute('type') === 'checkbox')).toHaveLength(desktop ? 1 : 0);
            walkAll(root, (element) => element.tagName === 'button')[1].click();
            await flushPromises();
            expect(clearCache).toHaveBeenCalledTimes(1);
            expect(cleanupSelected).not.toHaveBeenCalled();
            modal.onClose();
        } finally {
            if (descriptor) Object.defineProperty(Platform, 'isDesktopApp', descriptor);
            else Reflect.deleteProperty(Platform, 'isDesktopApp');
        }
    });

    it('does not clear a newly started image import when startup history finishes late', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'old-conversation' });
        await manager.initialize();
        await manager.startConversation('older conversation');
        let finishRead!: (turns: Awaited<ReturnType<ChatHistoryManager['getTurns']>>) => void;
        jest.spyOn(manager, 'getTurns').mockImplementation(() => new Promise((resolve) => { finishRead = resolve; }));
        const { view } = createView({ chatHistoryManager: manager });
        await view.onOpen();
        await flushPromises();
        const draft = (view as unknown as { composerDraft: ComposerDraft<MessageImage> }).composerDraft;
        const handle = draft.beginImport('new-photo.jpg');
        finishRead([]);
        await flushPromises();
        expect(draft.hasDraft('')).toBe(true);
        expect(handle.signal.aborted).toBe(false);
        await view.onClose();
    });

    it('consumes only its unchanged auto-restored draft when retrying a failed turn', async () => {
        const { view, containerEl, emitSettingsChanged } = createView();
        await view.onOpen();
        const editor = getTextArea(containerEl);
        // Native textarea.value assignment does not emit an input event. The
        // legacy mock setter does, so use native semantics for ownership here.
        Object.defineProperty(editor, 'value', { configurable: true, writable: true, value: '' });
        view.prefillComposer('first prompt');
        getElementByClass(containerEl, 'send-button-visible').click();
        await flushPromises();
        streamCalls[0].reject(new Error('offline'));
        await flushPromises();
        expect(editor.value).toBe('first prompt');
        getElementByClass(containerEl, 'retry-message-button').click();
        await flushPromises();
        expect(editor.value).toBe('');
        expect(streamCalls[1].prompt).toBe('first prompt');
        streamCalls[1].resolve();
        await flushPromises();
    });

    it('sends image-only selections as references and keeps the next draft on failure', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();
        const draft = (view as unknown as { composerDraft: ComposerDraft<MessageImage> }).composerDraft;
        const handle = draft.beginImport('photo.jpg');
        const image = { ref: { assetId: 'asset-1', contentHash: 'a'.repeat(64) }, label: 'photo.jpg', ordinal: 1 };
        draft.completeImport(handle, image);
        // Input refresh uses the production canSend predicate, including image-only content.
        getTextArea(containerEl).dispatchEvent('input');
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        expect(streamCalls[0].prompt).toBe('');
        expect(streamCalls[0].options.images).toEqual([image]);
        getTextArea(containerEl).value = 'next draft';
        getTextArea(containerEl).dispatchEvent('input');
        streamCalls[0].reject(new Error('offline'));
        await flushPromises();
        expect(getTextArea(containerEl).value).toBe('next draft');
        expect(draft.snapshot('next draft').images).toEqual([]);
        expect(getButtonsByClass(containerEl, 'retry-message-button')).toHaveLength(1);
    });

    it.each([['两张', 2], ['5张', 5]] as const)(
        'handles explicit @CreateImage %s with the requested count and a durable host-bound operation', async (quantity, count) => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'image-conversation' });
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        const submit = jest.fn(async (input: ImageGenerationSubmitInput) => {
            expect(await store.getConversation(input.conversationId)).not.toBeNull();
            if (input.count > 4) throw new Error('image_generation:count_exceeds_provider_limit');
            return { taskId: 'task_1' };
        });
        const confirmFirstUse = jest.fn(async () => true);
        Object.assign(plugin, { imageGenerationService: { list: async () => [], subscribe: () => () => undefined, submit },
            confirmImageGenerationFirstUse: confirmFirstUse });
        await view.onOpen();

        view.prefillComposer(`@CreateImage 请给我${quantity}蓝色猫`);
        getElementByClass(containerEl, 'send-button-visible').click();
        for (let i = 0; i < 5; i++) await flushPromises();

        if (count > 4) {
            expect(confirmFirstUse).not.toHaveBeenCalled();
            expect(submit).not.toHaveBeenCalled();
            expect(streamCalls).toHaveLength(1);
            expect(streamCalls[0].options.userText).toBe(`@CreateImage 请给我${quantity}蓝色猫`);
            await expect(streamCalls[0].options.createImage!.submit({ prompt: '蓝色猫', operation: 'generate', count,
                referenceImageRefs: [] })).rejects.toMatchObject({ facts: { executionState: 'not_started',
                    recovery: { allowedActions: ['correct_input'] } } });
            streamCalls[0].resolve();
            await waitForTurnCompletion(view);
        } else {
            await streamCalls[0].options.createImage!.submit({
                prompt: `请给我${quantity}蓝色猫`, operation: 'generate', count, referenceImageRefs: [],
            });
            expect(confirmFirstUse).toHaveBeenCalledTimes(1);
            expect(submit).toHaveBeenCalledTimes(1);
            expect(submit.mock.calls[0][0]).toMatchObject({ conversationId: 'image-conversation',
                count, userPrompt: `请给我${quantity}蓝色猫`, submittedPrompt: `请给我${quantity}蓝色猫`, operation: 'generate' });
            expect(streamCalls).toHaveLength(1);
            expect(streamCalls[0].prompt.startsWith(`请给我${quantity}蓝色猫`)).toBe(true);
            expect(streamCalls[0].options.createImage).toMatchObject({ conversationId: 'image-conversation',
                stableMessageId: submit.mock.calls[0][0].stableMessageId,
                operationId: submit.mock.calls[0][0].operationId });
            streamCalls[0].resolve();
            await flushPromises();
        }
    });

    it.each(['', '@CreateImage '])('keeps image creation outside the writing lifecycle when %simage creation persists a new conversation', async (prefix) => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'native-image-conversation' });
        const versions = new WritingVersionService(store);
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        const submit = jest.fn(async (_input: ImageGenerationSubmitInput) => ({ taskId: 'native-image-task' }));
        Object.assign(plugin, {
            writingVersions: versions, writingOutputProtocol: 'native',
            prepareWritingStyleForScene: async () => ({ context: '', revisionIds: [], isCurrent: () => true }),
            imageGenerationService: { list: async () => [], subscribe: () => () => undefined, submit },
            confirmImageGenerationFirstUse: async () => true,
        });
        await view.onOpen();
        view.prefillComposer(`${prefix}生成一张蓝色纸鹤`);
        getElementByClass(containerEl, 'send-button-visible').click();
        for (let i = 0; i < 5; i++) await flushPromises();
        const call = streamCalls[0];
        expect(call.options.writingContextHost).toBeUndefined();
        expect(call.options.writingRequest).toBeUndefined();
        await call.options.createImage!.submit({ prompt: '蓝色纸鹤', operation: 'generate', count: 1, referenceImageRefs: [] });
        expect(await store.getConversation('native-image-conversation')).not.toBeNull();
        expect(submit).toHaveBeenCalledTimes(1);
        call.onChunk('图片请求已提交。');
        await flushPromises();
        expect(allText(containerEl)).toContain('图片请求已提交。');
        expect(await versions.list('native-image-conversation')).toEqual([]);
        await view.onClose();
        call.resolve();
        await flushPromises();
    });

    it('does not offer a removed image task as a new generation reference', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'image-conversation' });
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        const ref = { assetId: 'removed-image', contentHash: 'a'.repeat(64) };
        const suppressed = { taskId: 'removed-task', operationId: 'old-operation',
            conversationId: 'image-conversation', stableMessageId: 'removed-message',
            deliverySuppressed: true, outputs: [{ outputId: 'output_0', providerOrdinal: 0,
                saveState: 'saved', assetRef: ref }] } as ImageGenerationTask;
        const getVersionForOutput = jest.fn(async () => null);
        const submit = jest.fn(async () => ({ taskId: 'unexpected' }));
        Object.assign(plugin, { imageGenerationService: { list: async () => [suppressed],
            subscribe: () => () => undefined, getVersionForOutput, submit } });
        await view.onOpen();
        view.prefillComposer('请把这张图片改成蓝色');
        getElementByClass(containerEl, 'send-button-visible').click();
        for (let i = 0; i < 5; i++) await flushPromises();
        const binding = streamCalls[0].options.createImage!;
        expect(streamCalls[0].options.commandGuidance).toContain('Available image ref tokens: none');
        // B-171: image facts stay bound; the note-source method is not duplicated here.
        expect(streamCalls[0].options.commandGuidance).toMatch(/(Only this request's attached image pixels were sent|The Chat model has not received image pixels)/);
        expect(streamCalls[0].options.commandGuidance).toContain('An explicit source control remains binding');
        expect(streamCalls[0].options.commandGuidance).not.toContain('For a note-based image, locate the requested note and pass sourceNotePath; clarify only an ambiguous or conflicting source');
        expect(streamCalls[0].prompt).not.toContain('Available image ref tokens');
        expect(getVersionForOutput).not.toHaveBeenCalled();
        await expect(binding.submit({ prompt: 'blue image', operation: 'edit', count: 1,
            referenceImageRefs: [`${ref.assetId}:${ref.contentHash}`] })).rejects.toMatchObject({ code: 'invalid_inputs', facts: { executionState: 'not_started' } });
        expect(submit).not.toHaveBeenCalled();
        streamCalls[0].resolve();
        await flushPromises();
        await view.onClose();
    });

    it('explains an incompatible Wan connection at the explicit Chat entry', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'image-conversation' });
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        Object.assign(plugin, { imageGenerationService: { list: async () => [], subscribe: () => () => undefined,
            submit: async () => { throw new Error('image_generation:connection_unavailable'); } },
        confirmImageGenerationFirstUse: async () => true });
        await view.onOpen();
        view.prefillComposer('@CreateImage 一只蓝色纸鹤');
        getElementByClass(containerEl, 'send-button-visible').click();
        for (let i = 0; i < 5; i++) await flushPromises();
        await expect(streamCalls[0].options.createImage!.submit({ prompt: '一只蓝色纸鹤',
            operation: 'generate', count: 1, referenceImageRefs: [] })).rejects.toThrow('image_generation:connection_unavailable');
        expect(streamCalls).toHaveLength(1);
        await view.onClose();
    });

    it('routes an explicit @CreateImage message to one image submission after reserving its conversation', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'explicit-image-conversation' });
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        const submit = jest.fn(async (_request?: unknown) => ({ taskId: 'image_task_one' }));
        Object.assign(plugin, { imageGenerationService: { list: async () => [], subscribe: () => () => undefined, submit },
            confirmImageGenerationFirstUse: async () => true });
        await view.onOpen();
        view.prefillComposer('@CreateImage 蓝色纸鹤，白色背景');
        getElementByClass(containerEl, 'send-button-visible').click();
        for (let i = 0; i < 5; i++) await flushPromises();
        await streamCalls[0].options.createImage!.submit({ prompt: '蓝色纸鹤，白色背景',
            operation: 'generate', count: 1, referenceImageRefs: [] });

        expect(submit).toHaveBeenCalledTimes(1);
        expect(submit).toHaveBeenCalledWith(expect.objectContaining({
            conversationId: 'explicit-image-conversation', operation: 'generate', count: 1,
            userPrompt: '蓝色纸鹤，白色背景', submittedPrompt: '蓝色纸鹤，白色背景', inputRefs: [],
        }));
        expect(await store.getConversation('explicit-image-conversation')).not.toBeNull();
        expect(streamCalls).toHaveLength(1);
        streamCalls[0].resolve();
        await flushPromises();
        await view.onClose();
    });

    it('uses the effective OpenAI model while retaining plain-image defaults of one image', async () => {
        const manager = new ChatHistoryManager({ store: new MemoryChatHistoryStore(), generateId: () => 'openai-plain' });
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        const connection = openAIImageConnection();
        const submit = jest.fn(async (_input: ImageGenerationSubmitInput) => ({ taskId: 'openai-image-task' }));
        Object.assign(plugin, { captureImageGenerationConnection: () => connection,
            getImageGenerationOptions: () => ({ model: connection.model!, count: 6, attachmentPathHint: 'images' }),
            imageGenerationService: { list: async () => [], subscribe: () => () => undefined, submit },
            confirmImageGenerationFirstUse: async () => true });
        await view.onOpen();
        view.prefillImageDraft('A blue paper crane');
        expect(allText(containerEl)).toContain('Plain image defaults: gpt-image-2.5-flare · 1');
        expect(getElementByClass(containerEl, 'pa-chat-create-image-model-select').disabled).toBe(true);
        getElementByClass(containerEl, 'send-button-visible').click();
        await waitForStreamCallCount(streamCalls, 1);
        await streamCalls[0].options.createImage!.submit({ prompt: 'A blue paper crane', operation: 'generate',
            count: 1, referenceImageRefs: [] });
        expect(submit).toHaveBeenCalledWith(expect.objectContaining({ model: 'gpt-image-2.5-flare', count: 1 }));
        streamCalls[0].resolve();
        await flushPromises();
        await view.onClose();
    });

    it('preserves new unsent input while the original image source verification is pending', async () => {
        const manager = new ChatHistoryManager({ store: new MemoryChatHistoryStore(), generateId: () => 'source-verification' });
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        let finishVerification!: () => void;
        const verification = new Promise<void>(resolve => { finishVerification = resolve; });
        const verify = jest.fn(() => verification);
        Object.assign(plugin, {
            imageGenerationService: { list: async () => [], subscribe: () => () => undefined },
            verifyImageTextSource: verify,
            isImageTextSourceCurrent: () => true,
        });
        await view.onOpen();
        view.prefillImageDraft('Original request', createImageTextSource());
        const textArea = getTextArea(containerEl);
        const send = getElementByClass(containerEl, 'send-button-visible');
        send.click();
        expect(verify).toHaveBeenCalledTimes(1);
        expect(streamCalls).toHaveLength(0);
        textArea.value = 'New unsent request';
        textArea.dispatchEvent('input');
        finishVerification();
        for (let index = 0; index < 8; index++) await flushPromises();
        try {
            expect(streamCalls).toHaveLength(0);
            expect(textArea.value).toBe('New unsent request');
        } finally {
            for (const call of streamCalls) call.resolve();
            await view.onClose();
        }
    });

    it('keeps OpenAI source defaults and per-request model/count changes without rewriting the connection', async () => {
        const manager = new ChatHistoryManager({ store: new MemoryChatHistoryStore(), generateId: () => 'openai-source' });
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        const connection = openAIImageConnection();
        const submit = jest.fn(async (_input: ImageGenerationSubmitInput) => ({ taskId: 'openai-source-task' }));
        Object.assign(plugin, { captureImageGenerationConnection: () => connection,
            getImageGenerationOptions: () => ({ model: connection.model!, count: 6, attachmentPathHint: 'images' }),
            imageGenerationService: { list: async () => [], subscribe: () => () => undefined, submit } });
        await view.onOpen();
        view.prefillImageDraft('A cover', createImageTextSource());
        const draft = (view as unknown as { composerDraft: ComposerDraft<MessageImage> }).composerDraft;
        expect(draft.snapshot('A cover').imageIntent?.generationOptions).toMatchObject({ model: 'gpt-image-1', count: 6 });
        getButtonByClass(containerEl, 'pa-chat-image-options-button').click();
        const model = getElementByClass(containerEl, 'pa-chat-create-image-model-select') as MockElement & { onchange(): void };
        model.value = 'gpt-image-2.5-flare';
        model.onchange();
        getButtonByClass(containerEl, 'pa-chat-image-options-button').click();
        const count = getElementByClass(containerEl, 'pa-chat-create-image-count-select') as MockElement & { onchange(): void };
        count.value = '7';
        count.onchange();
        expect(connection.sourceImageModel).toBe('gpt-image-1');
        getElementByClass(containerEl, 'send-button-visible').click();
        await waitForStreamCallCount(streamCalls, 1);
        await streamCalls[0].options.createImage!.submit({ prompt: 'A cover', operation: 'generate',
            count: 7, totalCount: 7, referenceImageRefs: [] });
        expect(submit).toHaveBeenCalledWith(expect.objectContaining({ model: 'gpt-image-2.5-flare', count: 7 }));
        expect(connection.sourceImageModel).toBe('gpt-image-1');
        streamCalls[0].resolve();
        await flushPromises();
        await view.onClose();
    });

    it.each([{ model: 'old-explicit-model', count: 6 }, { model: 'gpt-image-1', count: 11 }])(
        'retains incompatible source choices before text preparation or image submission: %j', async options => {
            const { view, plugin, containerEl } = createView();
            const submit = jest.fn(async (_input: ImageGenerationSubmitInput) => ({ taskId: 'unexpected-image' }));
            Object.assign(plugin, { captureImageGenerationConnection: () => openAIImageConnection(),
                imageGenerationService: { list: async () => [], subscribe: () => () => undefined, submit } });
            await view.onOpen();
            view.prefillImageDraft('Keep this supplement', createImageTextSource());
            const draft = (view as unknown as { composerDraft: ComposerDraft<MessageImage> }).composerDraft;
            draft.setImageGenerationOptions({ ...options, attachmentPathHint: 'images' });
            getElementByClass(containerEl, 'send-button-visible').click();
            await flushPromises();
            expect(getTextArea(containerEl).value).toBe('Keep this supplement');
            expect(draft.snapshot('Keep this supplement').imageIntent?.generationOptions).toMatchObject(options);
            expect(plugin.prepareFeaturedImagePrompt).not.toHaveBeenCalled();
            expect(mockStreamLLM).not.toHaveBeenCalled();
            expect(submit).not.toHaveBeenCalled();
            await view.onClose();
        },
    );

    it.each([false, true])('uses the image request identity during source preparation (credential changed: %s)', async credentialChanged => {
        const manager = new ChatHistoryManager({ store: new MemoryChatHistoryStore(), generateId: () => 'image-identity' });
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        const connection = openAIImageConnection();
        let release!: (value: string) => void;
        const prepared = new Promise<string>(resolve => { release = resolve; });
        const submit = jest.fn(async (_input: ImageGenerationSubmitInput) => ({ taskId: 'identity-image' }));
        Object.assign(plugin, { captureImageGenerationConnection: () => connection,
            getImageGenerationOptions: () => ({ model: connection.model!, count: 1, attachmentPathHint: '' }),
            prepareFeaturedImagePrompt: () => prepared,
            imageGenerationService: { list: async () => [], subscribe: () => () => undefined, submit } });
        await view.onOpen();
        view.prefillImageDraft('A cover', createImageTextSource());
        getElementByClass(containerEl, 'send-button-visible').click();
        await waitForStreamCallCount(streamCalls, 1);
        const call = streamCalls[0];
        try {
            const pending = call.options.createImage!.submit({ prompt: 'A cover', operation: 'generate', count: 1, referenceImageRefs: [] });
            await flushPromises();
            if (credentialChanged) connection.credentialRevision! += 1;
            else connection.revision += 1;
            release('Prepared cover');
            if (credentialChanged) {
                await expect(pending).rejects.toMatchObject({ cause: { message: 'image_generation:connection_changed' } });
                expect(submit).not.toHaveBeenCalled();
            } else {
                await expect(pending).resolves.toEqual({ taskId: 'identity-image' });
                expect(submit).toHaveBeenCalledTimes(1);
            }
        } finally {
            release('Cleanup');
            call.resolve();
            await flushPromises();
            await view.onClose();
        }
    });

    it('does not force generation when @CreateImage only asks for a prompt', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'prompt-only-conversation' });
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        const submit = jest.fn(async () => ({ taskId: 'unexpected_prompt_only' }));
        Object.assign(plugin, { imageGenerationService: { list: async () => [], subscribe: () => () => undefined, submit },
            confirmImageGenerationFirstUse: async () => true });
        await view.onOpen();
        view.prefillComposer('@CreateImage 只写一段 prompt，不要生成图片');
        expect(allText(containerEl)).toContain('Plain image defaults: wan2.7-image · 1');
        getElementByClass(containerEl, 'send-button-visible').click();
        await waitForStreamCallCount(streamCalls, 1);
        expect(streamCalls[0].options.commandGuidance).toContain('discussion or prompt writing may finish without generation');
        expect(streamCalls[0].prompt).not.toContain('Create the image now');
        expect(submit).not.toHaveBeenCalled();
        streamCalls[0].resolve();
        await flushPromises();
        await view.onClose();
    });

    it('defers the only CreateImage submission until the Agent returns a distinct description', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'deferred-image-conversation' });
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        const submit = jest.fn(async (_request?: unknown) => ({ taskId: 'prepared_image_task' }));
        Object.assign(plugin, { imageGenerationService: { list: async () => [], subscribe: () => () => undefined, submit },
            confirmImageGenerationFirstUse: async () => true });
        await view.onOpen();
        view.prefillComposer('@CreateImage 为这段文章创作配图');
        getElementByClass(containerEl, 'send-button-visible').click();
        await waitForStreamCallCount(streamCalls, 1);
        const call = streamCalls[0];
        const agentDescription = 'AGENT-PREPARED-SENTINEL: 水彩纸面上的蓝色纸鹤，柔和晨光，白色背景';
        try {
            expect(submit).not.toHaveBeenCalled();
            await call.options.createImage!.submit({ prompt: agentDescription, operation: 'generate',
                count: 1, referenceImageRefs: [] });
            expect(submit).toHaveBeenCalledTimes(1);
            expect(submit).toHaveBeenCalledWith(expect.objectContaining({
                conversationId: 'deferred-image-conversation', operation: 'generate', count: 1,
                userPrompt: '为这段文章创作配图', submittedPrompt: agentDescription, inputRefs: [],
            }));
        } finally {
            call.resolve();
            for (let index = 0; index < 5; index++) await flushPromises();
            await view.onClose();
        }
    });

    it('defers the only CreateImage submission and rejects a late Agent result after cancellation', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'cancelled-image-conversation' });
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        const submit = jest.fn(async (_request?: unknown) => ({ taskId: 'unexpected_cancelled_task' }));
        Object.assign(plugin, { imageGenerationService: { list: async () => [], subscribe: () => () => undefined, submit },
            confirmImageGenerationFirstUse: async () => true });
        await view.onOpen();
        view.prefillComposer('请为这段文章创作一张配图');
        getElementByClass(containerEl, 'send-button-visible').click();
        await waitForStreamCallCount(streamCalls, 1);
        const call = streamCalls[0];
        try {
            expect(submit).not.toHaveBeenCalled();
            getElementByClass(containerEl, 'cancel-button').click();
            expect(call.signal?.aborted).toBe(true);
            await expect(call.options.createImage!.submit({ prompt: 'LATE-CANCELLED-SENTINEL',
                operation: 'generate', count: 1, referenceImageRefs: [] })).rejects.toMatchObject({ code: 'source_changed', facts: { executionState: 'not_started' } });
            expect(submit).not.toHaveBeenCalled();
        } finally {
            call.resolve();
            for (let index = 0; index < 5; index++) await flushPromises();
            await view.onClose();
        }
    });

    it.each([false, true])('uses a naturally bound note and original request; revoke during preparation=%s', async revoke => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'natural-source-conversation' });
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        const source = createImageTextSource({ kind: 'note', text: 'NATURAL-NOTE-BODY',
            documentText: 'NATURAL-NOTE-BODY', selection: undefined });
        const submit = jest.fn<(input: ImageGenerationSubmitInput) => Promise<{ taskId: string }>>(
            async () => ({ taskId: 'natural_source_task' }));
        let current = true;
        const prepare = jest.fn<NonNullable<ChatHost['prepareFeaturedImagePrompt']>>(async input => {
            expect(input.isSourceCurrent?.()).toBe(true);
            if (revoke) current = false;
            return 'PREPARED-FROM-NATURAL-NOTE';
        });
        const resolve = jest.fn<NonNullable<ChatHost['resolveImageNoteSource']>>(async () => source);
        Object.assign(plugin, {
            imageGenerationService: { list: async () => [], subscribe: () => () => undefined, submit },
            prepareFeaturedImagePrompt: prepare, resolveImageNoteSource: resolve,
        });
        await view.onOpen();
        const rawRequest = '请根据刚提到的笔记生成封面，保留蓝色天空。';
        getTextArea(containerEl).value = rawRequest;
        getElementByClass(containerEl, 'send-button-visible').click();
        await waitForStreamCallCount(streamCalls, 1);
        const call = streamCalls[0];
        const guard = { isCurrent: () => current, isNoteDomainAllowed: () => current,
            isPathAllowed: (path: string) => current && path === source.path };
        const input = { prompt: 'MODEL-DESCRIPTION-IS-NOT-THE-USER-REQUEST', operation: 'generate' as const,
            count: 1, referenceImageRefs: [] as string[], sourceNotePath: source.path };
        try {
            const binding = call.options.createImage!;
            const boundSource = await binding.resolveImageNoteSource!(input, guard, call.signal);
            expect(boundSource).toBe(source);
            const accepted = binding.submit(input, () => current, source.inputLineage, () => current,
                undefined, { guard, signal: call.signal, textSource: boundSource });
            if (revoke) {
                await expect(accepted).rejects.toMatchObject({ facts: { executionState: 'not_started' } });
                expect(submit).not.toHaveBeenCalled();
            } else {
                await expect(accepted).resolves.toEqual({ taskId: 'natural_source_task' });
                expect(submit).toHaveBeenCalledWith(expect.objectContaining({
                    submittedPrompt: 'PREPARED-FROM-NATURAL-NOTE', inputLineage: source.inputLineage,
                    promptOrigin: expect.objectContaining({ kind: 'note', path: source.path }),
                }));
            }
            expect(resolve).toHaveBeenCalledWith(source.path, guard, call.signal);
            expect(prepare.mock.calls[0][0]).toMatchObject({ sourceText: source.text, userRequest: rawRequest });
        } finally {
            call.resolve();
            for (let index = 0; index < 5; index++) await flushPromises();
            await view.onClose();
        }
    });

    it('keeps an explicit selection when the Agent names its note and refuses a conflicting note', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'selected-source-conversation' });
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        const source = createImageTextSource();
        const resolve = jest.fn(async () => source);
        const submit = jest.fn(async () => ({ taskId: 'unexpected_task' }));
        Object.assign(plugin, { resolveImageNoteSource: resolve,
            imageGenerationService: { list: async () => [], subscribe: () => () => undefined, submit } });
        await view.onOpen();
        view.prefillImageDraft('根据选区生成一张图', source);
        getElementByClass(containerEl, 'send-button-visible').click();
        await waitForStreamCallCount(streamCalls, 1);
        const call = streamCalls[0];
        const guard = { isCurrent: () => true, isNoteDomainAllowed: () => true, isPathAllowed: () => true };
        const input = { prompt: 'A cover', operation: 'generate' as const, count: 1, referenceImageRefs: [] as string[] };
        try {
            const binding = call.options.createImage!;
            const selected = await binding.resolveImageNoteSource!({ ...input, sourceNotePath: source.path }, guard);
            expect(selected).toMatchObject({ kind: 'selection', text: source.text, selection: source.selection });
            expect(selected?.text).not.toContain('OUTSIDE-SELECTION');
            await expect(binding.resolveImageNoteSource!({ ...input, sourceNotePath: 'notes/another.md' }, guard))
                .rejects.toMatchObject({ code: 'source_conflict', facts: { executionState: 'not_started' } });
            expect(resolve).not.toHaveBeenCalled();
            expect(submit).not.toHaveBeenCalled();
        } finally {
            call.resolve();
            for (let index = 0; index < 5; index++) await flushPromises();
            await view.onClose();
        }
    });

    it('prepares an empty supplement from a count-titled source without treating its title as instructions', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'prepared-source-conversation' });
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        const source = createImageTextSource({ displayName: '一张图的想法' });
        const submit = jest.fn(async (_request?: unknown) => ({ taskId: 'prepared_source_task' }));
        let releasePreparation!: (value: string) => void;
        const preparation = new Promise<string>(resolve => { releasePreparation = resolve; });
        const prepare = jest.fn((_input: { sourceText: string }) => preparation);
        const confirmTextPreparationFirstUse = jest.fn(async () => true);
        const confirmImageFirstUse = jest.fn(async () => true);
        Object.assign(plugin, {
            imageGenerationService: { list: async () => [], subscribe: () => () => undefined, submit },
            confirmImageGenerationFirstUse: confirmImageFirstUse,
            confirmFeaturedImageTextPreparationFirstUse: confirmTextPreparationFirstUse,
            prepareFeaturedImagePrompt: prepare,
        });
        await view.onOpen();
        const draft = (view as unknown as { composerDraft: ComposerDraft<MessageImage> }).composerDraft;
        view.prefillImageDraft('', source);
        draft.setImageGenerationOptions({ model: 'wan2.7-image-pro', count: 2, attachmentPathHint: '/attachments/ai/' });
        getElementByClass(containerEl, 'send-button-visible').click();
        await waitForStreamCallCount(streamCalls, 1);
        const call = streamCalls[0];
        try {
            expect(prepare).not.toHaveBeenCalled();
            expect(submit).not.toHaveBeenCalled();

            const accepted = call.options.createImage!.submit({
                prompt: 'WRONG-MAIN-AGENT-CONTEXT-SENTINEL', operation: 'generate', count: 2, totalCount: 2, referenceImageRefs: [],
            });
            await flushPromises();
            expect(prepare).toHaveBeenCalledTimes(1);
            expect(confirmTextPreparationFirstUse).toHaveBeenCalledTimes(1);
            expect(confirmImageFirstUse).not.toHaveBeenCalled();
            expect(prepare.mock.calls[0][0]).toMatchObject({
                sourceText: source.text, userRequest: '', signal: call.signal,
            });
            expect(prepare.mock.calls[0][0].sourceText).not.toContain('OUTSIDE-SELECTION');
            expect(submit).not.toHaveBeenCalled();

            releasePreparation('FEATURED-PREPARED-SENTINEL');
            await expect(accepted).resolves.toEqual({ taskId: 'prepared_source_task' });
            expect(submit).toHaveBeenCalledTimes(1);
            expect(submit).toHaveBeenCalledWith(expect.objectContaining({
                conversationId: 'prepared-source-conversation',
                userPrompt: expect.stringContaining('一张图的想法'),
                submittedPrompt: 'FEATURED-PREPARED-SENTINEL',
                operation: 'generate',
                count: 2,
                model: 'wan2.7-image-pro',
                attachmentPathHint: '/attachments/ai/',
                countExplicitlyAuthorized: true,
                promptOrigin: expect.objectContaining({
                    kind: 'selection',
                    path: source.path,
                    selection: source.selection,
                    defaultUserPrompt: true,
                }),
            }));
            await expect(call.options.createImage!.submit({
                prompt: 'DUPLICATE-TOOL-SENTINEL', operation: 'generate', count: 2, totalCount: 2, referenceImageRefs: [],
            })).resolves.toEqual({ taskId: 'prepared_source_task' });
            expect(prepare).toHaveBeenCalledTimes(1);
            expect(submit).toHaveBeenCalledTimes(1);
            const acceptedReceipt = (submit.mock.calls[0][0] as { isSourceCurrent?: () => boolean }).isSourceCurrent;
            expect(acceptedReceipt?.()).toBe(true);
            call.resolve();
            await flushPromises();
            expect(acceptedReceipt?.()).toBe(true);
        } finally {
            releasePreparation('CLEANUP-PREPARED-SENTINEL');
            call.resolve();
            for (let index = 0; index < 5; index++) await flushPromises();
            await view.onClose();
        }
    });

    it('binds a valid Markdown selection when the CreateImage action is selected', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'selection-action-conversation' });
        const { view, plugin, containerEl, editor, app, markdownLeaf, markdownFile } = createView({
            withMarkdownLeaf: true,
            chatHistoryManager: manager,
        });
        Object.assign(markdownLeaf.view, { file: markdownFile });
        const documentText = 'OUTSIDE-ACTION-SELECTION INSIDE-ACTION-SELECTION OUTSIDE-ACTION-SELECTION';
        editor.getValue.mockReturnValue(documentText);
        editor.getSelection.mockReturnValue('INSIDE-ACTION-SELECTION');
        editor.getCursor.mockImplementation((side?: 'from' | 'to' | 'head' | 'anchor') => (
            side === 'from'
                ? { line: 0, ch: documentText.indexOf('INSIDE-ACTION-SELECTION') }
                : { line: 0, ch: documentText.indexOf('INSIDE-ACTION-SELECTION') + 'INSIDE-ACTION-SELECTION'.length }
        ));
        editor.posToOffset.mockImplementation((position: { ch?: number }) => position.ch ?? 0);
        Object.assign(plugin, { imageGenerationService: { list: async () => [],
            subscribe: () => () => undefined, submit: async () => ({ taskId: 'unexpected' }) } });
        await view.onOpen();
        const textArea = getTextArea(containerEl);
        textArea.value = '@';
        Object.assign(textArea, { selectionStart: 1, selectionEnd: 1,
            setRangeText: (replacement: string, start: number, end: number) => {
                textArea.value = `${textArea.value.slice(0, start)}${replacement}${textArea.value.slice(end)}`;
                Object.assign(textArea, { selectionStart: start + replacement.length, selectionEnd: start + replacement.length });
            } });
        textArea.dispatchEvent('input');
        getButtonByText(containerEl, 'CreateImage').click();

        const draft = (view as unknown as { composerDraft: ComposerDraft<MessageImage> }).composerDraft;
        const intent = draft.snapshot('').imageIntent;
        expect(intent?.textSource).toMatchObject({
            kind: 'selection',
            path: '0.unsorted/Dog.md',
            text: 'INSIDE-ACTION-SELECTION',
            selection: {
                from: documentText.indexOf('INSIDE-ACTION-SELECTION'),
                to: documentText.indexOf('INSIDE-ACTION-SELECTION') + 'INSIDE-ACTION-SELECTION'.length,
            },
        });
        expect(draft.canSend('')).toBe(true);
        const sourceTrigger = getButtonByClass(containerEl, 'pa-chat-create-image-source-button');
        const sourceMenu = getElementByClass(containerEl, 'pa-chat-create-image-source-menu');
        expect(sourceMenu.hidden).toBe(true);
        expect(sourceTrigger.getAttribute('aria-label')).toBe('Image source — Source: selection · Dog');
        sourceTrigger.click();
        expect(sourceMenu.hidden).toBe(false);
        expect(allText(sourceMenu)).toContain('Source: selection · Dog');
        expect(allText(sourceMenu)).toContain('INSIDE-ACTION-SELECTION');

        const otherFile = { path: '0.unsorted/Other.md', basename: 'Other', extension: 'md' };
        app.workspace.getActiveViewOfType.mockReturnValue({
            getViewType: () => 'markdown',
            file: otherFile,
            editor: {
                getValue: () => 'UNRELATED-NOTE-BODY',
                getSelection: () => '',
            },
        } as never);
        getButtonByText(sourceMenu, 'Use full note').click();
        expect(draft.snapshot('').imageIntent?.textSource).toMatchObject({
            kind: 'note',
            path: '0.unsorted/Dog.md',
            text: documentText,
        });

        draft.setImageTextSource(undefined);
        expect(draft.canSend('')).toBe(false);
        await view.onClose();
    });

    it('keeps image settings in one popover and only edits source-based requests', async () => {
        const documentListeners = new Map<string, Array<(event: { target: MockElement }) => void>>();
        const documentLike = {
            activeElement: null as MockElement | null,
            addEventListener: jest.fn((event: string, listener: (event: { target: MockElement }) => void) => {
                const listeners = documentListeners.get(event) ?? [];
                listeners.push(listener);
                documentListeners.set(event, listeners);
            }),
            removeEventListener: jest.fn((event: string, listener: (event: { target: MockElement }) => void) => {
                const listeners = documentListeners.get(event) ?? [];
                const index = listeners.indexOf(listener);
                if (index !== -1) listeners.splice(index, 1);
            }),
        };
        Object.defineProperty(globalThis, 'document', { configurable: true, value: withMockDomHelpers(documentLike) });
        const { view, plugin, containerEl } = createView();
        await view.onOpen();
        const draft = (view as unknown as { composerDraft: ComposerDraft<MessageImage> }).composerDraft;
        const imageActions = getElementByClass(containerEl, 'pa-chat-image-actions');
        const leftActions = getElementByClass(containerEl, 'pa-chat-composer-left-actions');
        const moreControl = getElementByClass(containerEl, 'pa-chat-more-control');
        const optionsTrigger = getButtonByClass(containerEl, 'pa-chat-image-options-button');
        const optionsControl = getElementByClass(leftActions, 'pa-chat-popover-control');
        const optionsMenu = getElementByClass(containerEl, 'pa-chat-create-image-options-menu');
        const modelSelect = getElementByClass(optionsMenu, 'pa-chat-create-image-model-select') as MockElement & {
            onchange: (() => void) | null;
        };

        expect(imageActions.children).toEqual([getButtonByClass(containerEl, 'pa-chat-add-images')]);
        expect(leftActions.children).toEqual([imageActions, moreControl, optionsControl]);
        expect(optionsMenu.hidden).toBe(true);
        expect(optionsControl.hidden).toBe(true);
        optionsTrigger.click();
        expect(optionsMenu.hidden).toBe(true);

        getTextArea(containerEl).value = '@CreateImage';
        expect(optionsControl.hidden).toBe(false);
        getTextArea(containerEl).value = 'ordinary compose';
        expect(optionsControl.hidden).toBe(true);
        getTextArea(containerEl).value = '';

        expect(view.prefillImageDraft('a blue bird')).toBe(true);
        expect(optionsControl.hidden).toBe(false);
        optionsTrigger.click();
        expect(optionsMenu.hidden).toBe(false);
        expect(documentLike.activeElement).toBe(optionsMenu);
        expect(modelSelect.disabled).toBe(true);
        expect(allText(optionsMenu)).toContain('Plain image defaults: wan2.7-image · 1');
        expect(mockStreamLLM).not.toHaveBeenCalled();

        getButtonByClass(containerEl, 'pa-chat-create-image-close').click();
        expect(optionsControl.hidden).toBe(true);
        expect(optionsMenu.hidden).toBe(true);
        getTextArea(containerEl).value = '';

        view.prefillImageDraft('', createImageTextSource());
        optionsTrigger.click();
        expect(optionsMenu.hidden).toBe(false);
        expect(modelSelect.disabled).toBe(false);
        expect(getElementByClass(optionsMenu, 'pa-chat-create-image-plain-options').hidden).toBe(true);
        modelSelect.value = 'wan2.7-image-pro';
        modelSelect.onchange?.();
        expect(optionsMenu.hidden).toBe(true);
        expect(documentLike.activeElement).toBe(optionsTrigger);
        expect(draft.snapshot('').imageIntent?.generationOptions).toMatchObject({
            model: 'wan2.7-image-pro', count: 1,
        });
        expect(plugin.getImageGenerationOptions).toHaveBeenLastCalledWith();

        getButtonByClass(containerEl, 'pa-chat-more-button').click();
        expect(getElementByClass(containerEl, 'pa-chat-composer-menu').hidden).toBe(false);
        optionsTrigger.click();
        expect(getElementByClass(containerEl, 'pa-chat-composer-menu').hidden).toBe(true);
        expect(optionsMenu.hidden).toBe(false);

        const sourceTrigger = getButtonByClass(containerEl, 'pa-chat-create-image-source-button');
        sourceTrigger.click();
        expect(optionsMenu.hidden).toBe(true);
        const sourceMenu = getElementByClass(containerEl, 'pa-chat-create-image-source-menu');
        expect(sourceMenu.hidden).toBe(false);
        expect(documentLike.activeElement).toBe(getButtonByText(sourceMenu, 'Use full note'));
        sourceTrigger.parentElement?.dispatchEvent('keydown', { key: 'Escape', preventDefault: jest.fn() });
        expect(sourceMenu.hidden).toBe(true);
        expect(documentLike.activeElement).toBe(sourceTrigger);

        sourceTrigger.click();
        expect(sourceMenu.hidden).toBe(false);
        for (const listener of [...documentListeners.get('click') ?? []]) {
            listener({ target: new MockElement('div') });
        }
        expect(sourceMenu.hidden).toBe(true);
        expect(mockStreamLLM).not.toHaveBeenCalled();

        await view.onClose();
        expect(documentListeners.get('click')).toHaveLength(0);
    });

    it('keeps the captured source after sending even if another note becomes active', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'stable-source-conversation' });
        const { view, plugin, containerEl, editor } = createView({ chatHistoryManager: manager });
        const source = createImageTextSource();
        const prepare = jest.fn(async (_input: { sourceText: string }) => 'STABLE-SOURCE-SENTINEL');
        Object.assign(plugin, {
            imageGenerationService: { list: async () => [], subscribe: () => () => undefined,
                submit: async () => ({ taskId: 'stable_source_task' }) },
            prepareFeaturedImagePrompt: prepare,
        });
        await view.onOpen();
        const draft = (view as unknown as { composerDraft: ComposerDraft<MessageImage> }).composerDraft;
        view.prefillImageDraft('', source);
        getElementByClass(containerEl, 'send-button-visible').click();
        await waitForStreamCallCount(streamCalls, 1);
        editor.getValue.mockReturnValue('UNRELATED-NEXT-NOTE sentinel');
        const call = streamCalls[0];
        try {
            await call.options.createImage!.submit({ prompt: 'wrong source', operation: 'generate',
                count: 1, referenceImageRefs: [] });
            expect(prepare.mock.calls[0]?.[0]).toMatchObject({ sourceText: source.text });
            expect(JSON.stringify(prepare.mock.calls)).not.toContain('UNRELATED-NEXT-NOTE');
        } finally {
            call.resolve();
            for (let index = 0; index < 5; index++) await flushPromises();
            await view.onClose();
        }
    });

    it('prepares distinct source subrequests with trusted host ordinals and the original request', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'distinct-source-conversation' });
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        const source = createImageTextSource();
        const submit = jest.fn(async (_request?: unknown) => ({ taskId: `distinct_source_task_${submit.mock.calls.length}` }));
        const prepare = jest.fn(async (input: { imageOrdinal?: number }) => `PREPARED-ITEM-${input.imageOrdinal}`);
        Object.assign(plugin, {
            imageGenerationService: { list: async () => [], subscribe: () => () => undefined, submit },
            prepareFeaturedImagePrompt: prepare,
            confirmImageGenerationFirstUse: async () => true,
        });
        await view.onOpen();
        view.prefillImageDraft('一张画蓝色猫，一张画红色狗', source);
        (view as unknown as { composerDraft: ComposerDraft<MessageImage> }).composerDraft
            .setImageGenerationOptions({ model: 'wan2.7-image-pro', count: 2, attachmentPathHint: '' });
        getElementByClass(containerEl, 'send-button-visible').click();
        await waitForStreamCallCount(streamCalls, 1);
        const call = streamCalls[0];
        try {
            await call.options.createImage!.submit({ prompt: 'AGENT-ONLY-FIRST-SENTINEL',
                operation: 'generate', count: 1, referenceImageRefs: [], subrequestIndex: 1 });
            await call.options.createImage!.submit({ prompt: 'AGENT-ONLY-SECOND-SENTINEL',
                operation: 'generate', count: 1, referenceImageRefs: [], subrequestIndex: 2 });
            expect(prepare).toHaveBeenCalledTimes(2);
            expect(prepare.mock.calls[0][0]).toMatchObject({
                sourceText: source.text, userRequest: '一张画蓝色猫，一张画红色狗',
                imageOrdinal: 1, imageTotal: 2,
            });
            expect(prepare.mock.calls[1][0]).toMatchObject({
                sourceText: source.text, userRequest: '一张画蓝色猫，一张画红色狗',
                imageOrdinal: 2, imageTotal: 2,
            });
            expect(JSON.stringify(prepare.mock.calls)).not.toContain('AGENT-ONLY');
            expect(submit).toHaveBeenNthCalledWith(1, expect.objectContaining({
                submittedPrompt: 'PREPARED-ITEM-1', count: 1, model: 'wan2.7-image-pro',
            }));
            expect(submit).toHaveBeenNthCalledWith(2, expect.objectContaining({
                submittedPrompt: 'PREPARED-ITEM-2', count: 1, model: 'wan2.7-image-pro',
            }));
        } finally {
            call.resolve();
            for (let index = 0; index < 5; index++) await flushPromises();
            await view.onClose();
        }
    });

    it.each([
        ['explicit one versus saved two', '@CreateImage 只生成一张蓝色纸鹤', 2],
        ['distinct two versus saved one', '@CreateImage 一张蓝色猫，一张红色狗', 1],
        ['distinct two versus saved three', '@CreateImage 一张蓝色猫，一张红色狗', 3],
    ] as const)('lets Agent interpret %s and rejects a conflicting structured total', async (_name, prompt, count) => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'count-conflict-conversation' });
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        const submit = jest.fn(async () => ({ taskId: 'unexpected_count_conflict' }));
        Object.assign(plugin, { imageGenerationService: { list: async () => [], subscribe: () => () => undefined,
            submit }, confirmImageGenerationFirstUse: async () => true });
        await view.onOpen();
        view.prefillImageDraft(prompt, createImageTextSource());
        (view as unknown as { composerDraft: ComposerDraft<MessageImage> }).composerDraft
            .setImageGenerationOptions({ model: 'wan2.7-image-pro', count, attachmentPathHint: '' });
        getElementByClass(containerEl, 'send-button-visible').click();
        for (let index = 0; index < 5; index++) await flushPromises();

        expect(streamCalls).toHaveLength(1);
        expect(streamCalls[0].options.userText).toBe(prompt);
        await expect(streamCalls[0].options.createImage!.submit({ prompt: '蓝色猫', operation: 'generate', count: 1,
            totalCount: count === 2 ? 1 : 2, referenceImageRefs: [] })).rejects.toMatchObject({
                code: 'plan_conflict', facts: { executionState: 'not_started' } });
        expect(submit).not.toHaveBeenCalled();
        streamCalls[0].resolve();
        await waitForTurnCompletion(view);
        await view.onClose();
    });

    it('does not prepare or submit a source-based image when first-use disclosure is declined', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'declined-first-use-conversation' });
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        const submit = jest.fn(async () => ({ taskId: 'unexpected_first_use_task' }));
        const prepare = jest.fn(async () => 'UNEXPECTED-PREPARED');
        Object.assign(plugin, {
            imageGenerationService: { list: async () => [], subscribe: () => () => undefined, submit },
            prepareFeaturedImagePrompt: prepare,
            confirmFeaturedImageTextPreparationFirstUse: async () => false,
        });
        await view.onOpen();
        view.prefillImageDraft('', createImageTextSource());
        getElementByClass(containerEl, 'send-button-visible').click();
        await waitForStreamCallCount(streamCalls, 1);
        try {
            await expect(streamCalls[0].options.createImage!.submit({ prompt: 'request',
                operation: 'generate', count: 1, referenceImageRefs: [] })).rejects.toMatchObject({ code: 'cancelled', facts: { executionState: 'not_started' } });
            expect(prepare).not.toHaveBeenCalled();
            expect(submit).not.toHaveBeenCalled();
        } finally {
            streamCalls[0].resolve();
            for (let index = 0; index < 5; index++) await flushPromises();
            await view.onClose();
        }
    });

    it('keeps Wan at zero when Featured prompt preparation fails', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'failed-preparation-conversation' });
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        const source = createImageTextSource();
        const submit = jest.fn(async () => ({ taskId: 'unexpected_preparation_task' }));
        Object.assign(plugin, {
            imageGenerationService: { list: async () => [], subscribe: () => () => undefined, submit },
            prepareFeaturedImagePrompt: async () => { throw new Error('featured_image_prompt:result_too_large'); },
        });
        await view.onOpen();
        const draft = (view as unknown as { composerDraft: ComposerDraft<MessageImage> }).composerDraft;
        view.prefillImageDraft('', source);
        getElementByClass(containerEl, 'send-button-visible').click();
        await waitForStreamCallCount(streamCalls, 1);
        const call = streamCalls[0];
        try {
            await expect(call.options.createImage!.submit({ prompt: 'wrong source', operation: 'generate',
                count: 1, referenceImageRefs: [] })).rejects.toMatchObject({ code: 'preparation_failed', cause: { message: 'featured_image_prompt:result_too_large' }, facts: { executionState: 'not_started' } });
            expect(submit).not.toHaveBeenCalled();
        } finally {
            call.resolve();
            for (let index = 0; index < 5; index++) await flushPromises();
            await view.onClose();
        }
    });

    it('does not submit prepared text after the Wan connection revision changes', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'wan-connection-conversation' });
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        const source = createImageTextSource();
        const submit = jest.fn(async () => ({ taskId: 'unexpected_connection_task' }));
        let connectionRevision = 7;
        let releasePreparation!: (value: string) => void;
        const preparation = new Promise<string>(resolve => { releasePreparation = resolve; });
        Object.assign(plugin, {
            imageGenerationService: { list: async () => [], subscribe: () => () => undefined, submit },
            prepareFeaturedImagePrompt: () => preparation,
            captureImageGenerationConnection: () => ({
                mode: 'dedicated-wan', baseURL: 'https://image.example',
                synchronousEndpoint: 'unused', asynchronousEndpoint: 'unused', tasksEndpoint: 'unused',
                credentialSlot: 'image-token', revision: connectionRevision,
            }),
        });
        await view.onOpen();
        view.prefillImageDraft('', source);
        getElementByClass(containerEl, 'send-button-visible').click();
        await waitForStreamCallCount(streamCalls, 1);
        const call = streamCalls[0];
        try {
            const accepted = call.options.createImage!.submit({ prompt: 'request', operation: 'generate',
                count: 1, referenceImageRefs: [] });
            await flushPromises();
            connectionRevision = 8;
            releasePreparation('PREPARED-AFTER-CONNECTION-CHANGE');
            await expect(accepted).rejects.toMatchObject({ code: 'preparation_failed', cause: { message: 'image_generation:connection_changed' }, facts: { executionState: 'not_started' } });
            expect(submit).not.toHaveBeenCalled();
        } finally {
            releasePreparation('CLEANUP-PREPARED');
            call.resolve();
            for (let index = 0; index < 5; index++) await flushPromises();
            await view.onClose();
        }
    });

    it('does not submit a source-based result that arrives after cancellation', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'cancelled-preparation-conversation' });
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        const source = createImageTextSource();
        const submit = jest.fn(async () => ({ taskId: 'unexpected_cancelled_preparation' }));
        let releasePreparation!: (value: string) => void;
        const preparation = new Promise<string>(resolve => { releasePreparation = resolve; });
        Object.assign(plugin, {
            imageGenerationService: { list: async () => [], subscribe: () => () => undefined, submit },
            prepareFeaturedImagePrompt: () => preparation,
        });
        await view.onOpen();
        const draft = (view as unknown as { composerDraft: ComposerDraft<MessageImage> }).composerDraft;
        view.prefillImageDraft('', source);
        getElementByClass(containerEl, 'send-button-visible').click();
        await waitForStreamCallCount(streamCalls, 1);
        const call = streamCalls[0];
        try {
            const accepted = call.options.createImage!.submit({ prompt: 'late source', operation: 'generate',
                count: 1, referenceImageRefs: [] });
            await flushPromises();
            getElementByClass(containerEl, 'cancel-button').click();
            releasePreparation('LATE-CANCELLED-PREPARED-SENTINEL');
            await expect(accepted).rejects.toMatchObject({ code: 'preparation_failed', cause: { message: 'Image request is no longer current.' }, facts: { executionState: 'not_started' } });
            expect(submit).not.toHaveBeenCalled();
        } finally {
            releasePreparation('CLEANUP-CANCELLED-SENTINEL');
            call.resolve();
            for (let index = 0; index < 5; index++) await flushPromises();
            await view.onClose();
        }
    });

    it('passes only the explicitly selected reference image to @CreateImage', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'reference-image-conversation' });
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        const submit = jest.fn(async (_request?: ImageGenerationSubmitInput) => ({ taskId: 'reference_task' }));
        Object.assign(plugin, { imageGenerationService: { list: async () => [], subscribe: () => () => undefined, submit },
            confirmImageGenerationFirstUse: async () => true });
        await view.onOpen();
        const selected = { ref: { assetId: 'selected_image', contentHash: 'a'.repeat(64) }, label: 'selected.png', ordinal: 1 };
        const draft = (view as unknown as { composerDraft: ComposerDraft<MessageImage> }).composerDraft;
        const handle = draft.beginImport(selected.label);
        draft.completeImport(handle, selected);
        draft.setImageIntent({ operation: 'reference', referenceImageRefs: [selected.ref] });
        const editor = getTextArea(containerEl);
        editor.value = '@CreateImage 参考这张图的配色，画一只纸鹤';
        editor.dispatchEvent('input');
        getElementByClass(containerEl, 'send-button-visible').click();
        for (let i = 0; i < 5; i++) await flushPromises();
        await streamCalls[0].options.createImage!.submit({
            prompt: '参考这张图的配色，画一只纸鹤', operation: 'reference', count: 1,
            referenceImageRefs: [`${selected.ref.assetId}:${selected.ref.contentHash}`],
        });

        expect(submit).toHaveBeenCalledTimes(1);
        expect(submit).toHaveBeenCalledWith(expect.objectContaining({ operation: 'reference', count: 1,
            inputRefs: [selected.ref], submittedPrompt: '参考这张图的配色，画一只纸鹤' }));
        expect(streamCalls[0].options.images).toEqual([selected]);
        streamCalls[0].resolve();
        await flushPromises();
        await view.onClose();
    });

    it('lets Agent submit separately requested @CreateImage subjects under one stated image budget', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'separate-images-conversation' });
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        const submit = jest.fn(async (_request?: unknown) => ({ taskId: 'local_image_task' }));
        Object.assign(plugin, { imageGenerationService: { list: async () => [], subscribe: () => () => undefined, submit },
            confirmImageGenerationFirstUse: async () => true });
        await view.onOpen();
        view.prefillComposer('@CreateImage 一张蓝色猫，一张红色狗');
        getElementByClass(containerEl, 'send-button-visible').click();
        for (let i = 0; i < 5; i++) await flushPromises();

        expect(submit).not.toHaveBeenCalled();
        const binding = streamCalls[0].options.createImage!;
        await binding.submit({ prompt: '蓝色猫', operation: 'generate', count: 1, totalCount: 2,
            referenceImageRefs: [], subrequestIndex: 1 });
        await binding.submit({ prompt: '红色狗', operation: 'generate', count: 1, totalCount: 2,
            referenceImageRefs: [], subrequestIndex: 2 });
        expect(submit).toHaveBeenCalledTimes(2);
        expect(submit).toHaveBeenNthCalledWith(1, expect.objectContaining({
            submittedPrompt: '蓝色猫', count: 1, operation: 'generate', model: 'wan2.7-image',
        }));
        expect(submit).toHaveBeenNthCalledWith(2, expect.objectContaining({
            submittedPrompt: '红色狗', count: 1, model: 'wan2.7-image',
            operationId: expect.stringContaining('-sub2'),
        }));
        await expect(binding.submit({ prompt: '绿色鸟', operation: 'generate', count: 1, totalCount: 2,
            referenceImageRefs: [], subrequestIndex: 3 })).rejects.toMatchObject({ code: 'plan_conflict', facts: { executionState: 'not_started' } });
        streamCalls[0].resolve();
        await flushPromises();
        await view.onClose();
    });

    it('allows discussion with no structured image plan and no task', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'incomplete-images-conversation' });
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        const submit = jest.fn(async () => ({ taskId: 'unexpected' }));
        Object.assign(plugin, { imageGenerationService: { list: async () => [], subscribe: () => () => undefined, submit },
            confirmImageGenerationFirstUse: async () => true });
        await view.onOpen();
        const editor = getTextArea(containerEl);
        // Programmatic textarea.value assignments do not emit input in Obsidian.
        Object.defineProperty(editor, 'value', { configurable: true, writable: true, value: '' });
        view.prefillComposer('@CreateImage 一张蓝色猫，一张红色狗');
        getElementByClass(containerEl, 'send-button-visible').click();
        for (let i = 0; i < 5; i++) await flushPromises();
        streamCalls[0].resolve();
        for (let i = 0; i < 5; i++) await flushPromises();
        expect(submit).not.toHaveBeenCalled();
        expect(allText(containerEl)).not.toContain('Only 0');
        expect(getElementsByClass(containerEl, 'retry-message-button')).toHaveLength(0);
        expect(editor.value).toBe('');
        await view.onClose();
    });

    it('retains an unknown no-ID submission across actual Retry and new factory instances', async () => {
        const manager = new ChatHistoryManager({ store: new MemoryChatHistoryStore(), generateId: () => 'unknown-image-retry' });
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        const submit = jest.fn(async () => { throw new Error('durable acceptance unresolved without task ID'); });
        Object.assign(plugin, { imageGenerationService: { list: async () => [], subscribe: () => () => undefined, submit },
            confirmImageGenerationFirstUse: async () => true });
        await view.onOpen();
        view.prefillComposer('@CreateImage 画一只蓝色猫');
        getElementByClass(containerEl, 'send-button-visible').click();
        await waitForStreamCallCount(streamCalls, 1);
        const firstBinding = streamCalls[0].options.createImage!;
        const original = { prompt: '蓝色猫', operation: 'generate' as const, count: 1, referenceImageRefs: [] };
        const first = await createCreateImageTool(firstBinding).execute(original, {} as ChatToolContext);
        expect(first).toMatchObject({ ok: false, executionState: 'acceptance_unknown' });
        expect(first.resultFact).toEqual({ kind: 'unknown', operationId: firstBinding.operationId });
        streamCalls[0].reject(new Error('terminal transport fault'));
        await waitForTurnCompletion(view);
        getElementByClass(containerEl, 'retry-message-button').click();
        await waitForStreamCallCount(streamCalls, 2);
        const retry = streamCalls[1].options.createImage!;
        expect(retry).not.toBe(firstBinding);
        expect(retry.stableMessageId).toBe(firstBinding.stableMessageId);
        expect(retry.operationId).toBe(firstBinding.operationId);
        const newFactory = createCreateImageTool(retry);
        expect(await newFactory.execute({ ...original, prompt: 'changed', totalCount: 4 }, {} as ChatToolContext))
            .toMatchObject({ ok: false, executionState: 'acceptance_unknown' });
        const unstarted = await newFactory.execute({ ...original, subrequestIndex: 2, totalCount: 4 }, {} as ChatToolContext);
        expect(unstarted).toMatchObject({ ok: false, executionState: 'not_started',
            recovery: { code: 'image_operation_unresolved', allowedActions: ['needs_user'] } });
        expect(unstarted.resultFact).toBeUndefined();
        expect(await newFactory.execute(original, {} as ChatToolContext))
            .toMatchObject({ executionState: 'acceptance_unknown', resultFact: first.resultFact });
        expect(submit).toHaveBeenCalledTimes(1);
        streamCalls[1].resolve();
        await waitForTurnCompletion(view);
        await view.onClose();
    });

    it('verifies a persisted task after lost acknowledgement and continues only the original image plan', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'verified-image-retry' });
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        const submit = jest.fn(async (request: ImageGenerationSubmitInput) => {
            const now = new Date().toISOString();
            const task: ImageGenerationTask = { schemaVersion: 1, taskId: `task-${submit.mock.calls.length}`,
                operationId: request.operationId, stableMessageId: request.stableMessageId, conversationId: request.conversationId,
                createdAt: now, updatedAt: now, revision: 0, state: 'prepared', outputs: [],
                connection: { mode: 'inherit-chat', endpointIdentity: 'https://fixture.invalid', credentialSlot: 'fixture', revision: 0 },
                request: { userPrompt: request.userPrompt, submittedPrompt: request.submittedPrompt, operation: request.operation,
                    count: request.count, totalCount: request.totalCount, model: 'wan2.7-image', inputRefs: request.inputRefs } };
            await store.putImageGenerationTask(task);
            if (submit.mock.calls.length === 1) throw new Error('persisted, acknowledgement lost');
            return { taskId: task.taskId };
        });
        Object.assign(plugin, { imageGenerationService: { list: (id: string) => store.listImageGenerationTasks(id),
            get: (id: string) => store.getImageGenerationTask(id), subscribe: () => () => undefined, submit },
            confirmImageGenerationFirstUse: async () => true });
        await view.onOpen();
        view.prefillComposer('@CreateImage 一张蓝色猫，一张红色狗');
        getElementByClass(containerEl, 'send-button-visible').click();
        await waitForStreamCallCount(streamCalls, 1);
        const first = { prompt: '蓝色猫', operation: 'generate' as const, count: 1, totalCount: 2,
            subrequestIndex: 1, referenceImageRefs: [] };
        expect(await createCreateImageTool(streamCalls[0].options.createImage!).execute(first, {} as ChatToolContext))
            .toMatchObject({ ok: false, executionState: 'acceptance_unknown' });
        streamCalls[0].reject(new Error('terminal fault'));
        await waitForTurnCompletion(view);
        getElementByClass(containerEl, 'retry-message-button').click();
        await waitForStreamCallCount(streamCalls, 2);
        const tool = createCreateImageTool(streamCalls[1].options.createImage!);
        expect(await tool.execute(first, {} as ChatToolContext)).toMatchObject({ ok: true, content: { taskId: 'task-1' } });
        expect(await tool.execute({ ...first, prompt: '红色狗', subrequestIndex: 2 }, {} as ChatToolContext))
            .toMatchObject({ ok: true, content: { taskId: 'task-2' } });
        const tasks = await store.listImageGenerationTasks('verified-image-retry');
        expect(tasks).toHaveLength(2);
        expect(tasks.reduce((sum, task) => sum + task.request.count, 0)).toBe(2);
        expect(submit).toHaveBeenCalledTimes(2);
        expect(submit.mock.calls[0][0].operationId).not.toBe(submit.mock.calls[1][0].operationId);
        expect(tasks.map(task => task.request.totalCount)).toEqual([2, 2]);
        streamCalls[1].resolve();
        await waitForTurnCompletion(view);
        expect(getElementsByClass(containerEl, 'retry-message-button')).toHaveLength(0);
        await view.onClose();
    });

    it('releases only a definitely unaccepted image slot for corrected structured input', async () => {
        const manager = new ChatHistoryManager({ store: new MemoryChatHistoryStore(), generateId: () => 'image-repair' });
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        const submit = jest.fn(async () => ({ taskId: 'corrected-task' }))
            .mockRejectedValueOnce(new ImagePreacceptError('invalid_request'));
        Object.assign(plugin, { imageGenerationService: { list: async () => [], subscribe: () => () => undefined, submit },
            confirmImageGenerationFirstUse: async () => true });
        await view.onOpen();
        view.prefillComposer('@CreateImage 画两只猫');
        getElementByClass(containerEl, 'send-button-visible').click();
        await waitForStreamCallCount(streamCalls, 1);
        const tool = createCreateImageTool(streamCalls[0].options.createImage!);
        const input = { prompt: '猫', operation: 'generate' as const, count: 2, totalCount: 2, referenceImageRefs: [] };
        expect(await tool.execute(input, {} as ChatToolContext)).toMatchObject({ ok: false, executionState: 'not_started' });
        expect(await tool.execute({ ...input, prompt: '两只蓝色猫' }, {} as ChatToolContext))
            .toMatchObject({ ok: true, content: { taskId: 'corrected-task' } });
        expect(submit).toHaveBeenCalledTimes(2);
        streamCalls[0].resolve();
        await waitForTurnCompletion(view);
        expect(getElementsByClass(containerEl, 'retry-message-button')).toHaveLength(0);
        await view.onClose();
    });

    it.each([true, false])('keeps a pending submission through cancellation and Retry (accepted=%s)', async accepted => {
        const manager = new ChatHistoryManager({ store: new MemoryChatHistoryStore(), generateId: () => 'pending-image-retry' });
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        let finish!: (value: { taskId: string }) => void;
        let reject!: (reason: Error) => void;
        const pending = new Promise<{ taskId: string }>((resolve, fail) => { finish = resolve; reject = fail; });
        const submit = jest.fn(() => pending);
        Object.assign(plugin, { imageGenerationService: { list: async () => [], subscribe: () => () => undefined, submit },
            confirmImageGenerationFirstUse: async () => true });
        await view.onOpen();
        view.prefillComposer('@CreateImage 画蓝色猫');
        getElementByClass(containerEl, 'send-button-visible').click();
        await waitForStreamCallCount(streamCalls, 1);
        const input = { prompt: '猫', operation: 'generate' as const, count: 1, referenceImageRefs: [] };
        const first = createCreateImageTool(streamCalls[0].options.createImage!).execute(input, {} as ChatToolContext);
        for (let i = 0; i < 8 && !submit.mock.calls.length; i++) await flushPromises();
        expect(submit).toHaveBeenCalledTimes(1);
        getElementByClass(containerEl, 'cancel-button').click();
        streamCalls[0].reject(new DOMException('Aborted', 'AbortError'));
        await waitForTurnCompletion(view);
        getElementByClass(containerEl, 'retry-message-button').click();
        await waitForStreamCallCount(streamCalls, 2);
        const retry = createCreateImageTool(streamCalls[1].options.createImage!);
        const retained = retry.execute({ ...input, prompt: 'changed' }, {} as ChatToolContext);
        expect(await retry.execute({ ...input, totalCount: 2, subrequestIndex: 2 }, {} as ChatToolContext))
            .toMatchObject({ ok: false, executionState: 'not_started',
                recovery: { code: 'image_operation_unresolved', allowedActions: ['needs_user'] } });
        if (accepted) finish({ taskId: 'late-task' }); else reject(new Error('late unknown'));
        expect(await first).toMatchObject({ ok: accepted });
        expect(await retained).toMatchObject({ ok: accepted });
        expect(submit).toHaveBeenCalledTimes(1);
        streamCalls[1].resolve();
        await waitForTurnCompletion(view);
        await view.onClose();
    });

    it('keeps a later text turn and draft intact when an earlier image task completes', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'background-image-conversation' });
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        let task: ImageGenerationTask | undefined;
        let notifyTask: ((updated: ImageGenerationTask) => void) | undefined;
        const submit = jest.fn(async (request: ImageGenerationSubmitInput) => {
            task = {
                schemaVersion: 1, taskId: 'background_task', operationId: request.operationId,
                conversationId: request.conversationId, stableMessageId: request.stableMessageId,
                createdAt: '2026-09-18T00:00:00.000Z', updatedAt: '2026-09-18T00:00:00.000Z', revision: 1,
                request: { userPrompt: request.userPrompt, submittedPrompt: request.submittedPrompt,
                    operation: request.operation, model: 'wan2.7-image', count: request.count, inputRefs: [] },
                connection: { mode: 'inherit-chat', endpointIdentity: 'https://dashscope.aliyuncs.com',
                    credentialSlot: 'chat', revision: 0 },
                state: 'running', outputs: [],
            };
            notifyTask?.(task);
            return { taskId: task.taskId };
        });
        Object.assign(plugin, { imageGenerationService: {
            list: async (conversationId: string) => task?.conversationId === conversationId ? [task] : [],
            subscribe: (listener: (updated: ImageGenerationTask) => void) => {
                notifyTask = listener; return () => { notifyTask = undefined; };
            },
            submit,
        }, confirmImageGenerationFirstUse: async () => true });
        await view.onOpen();
        const editor = getTextArea(containerEl);
        Object.defineProperty(editor, 'value', { configurable: true, writable: true, value: '' });
        view.prefillComposer('@CreateImage 蓝色纸鹤');
        getElementByClass(containerEl, 'send-button-visible').click();
        for (let i = 0; i < 5; i++) await flushPromises();
        await streamCalls[0].options.createImage!.submit({ prompt: '蓝色纸鹤',
            operation: 'generate', count: 1, referenceImageRefs: [] });
        expect(submit).toHaveBeenCalledTimes(1);
        streamCalls[0].onChunk('Image request is running.');
        streamCalls[0].resolve();
        for (let i = 0; i < 5; i++) await flushPromises();

        view.prefillComposer('Tell me about watercolor paper');
        getElementByClass(containerEl, 'send-button-visible').click();
        for (let i = 0; i < 5; i++) await flushPromises();
        expect(streamCalls).toHaveLength(2);
        expect(streamCalls[1].prompt).toContain('Tell me about watercolor paper');
        expect(submit).toHaveBeenCalledTimes(1);
        streamCalls[1].onChunk('Watercolor paper is textured.');
        view.prefillComposer('My next unsent message');
        const draftBeforeCompletion = editor.value;

        task = { ...task!, state: 'completed', revision: 2, outputs: [{ outputId: 'output_1', providerOrdinal: 0,
            saveState: 'saved', assetRef: { assetId: 'image_1', contentHash: 'a'.repeat(64) } }] };
        notifyTask?.(task);
        const mount = imageTaskMount('background_task');
        const card = mount.container as unknown as MockElement;
        const messageParent = card.parentElement!;
        expect(mount.props.task.state).toBe('completed');
        expect(mount.props.getMessageActions().map(action => action.label))
            .toEqual(expect.arrayContaining(['Copy message', 'Add to editor', 'Delete']));
        expect(mount.props.getMessageActions().find(action => action.id === 'message-action:trash-2')?.disabled).toBe(true);
        expect(messageParent.classList.contains('llm-message')).toBe(true);
        const cardSiblings = messageParent.children;
        const responseDetails = cardSiblings[cardSiblings.indexOf(card) + 1];
        expect(responseDetails.classList.contains('pa-chat-image-response-details')).toBe(true);
        expect(responseDetails.getAttribute('open')).toBe(null);
        expect(getElementByClass(responseDetails, 'message-content')).toBeTruthy();
        expect(cardSiblings[cardSiblings.indexOf(card) + 2].classList.contains('message-action-toolbar')).toBe(true);
        expect(getElementByClass(messageParent, 'message-action-toolbar').hidden).toBe(true);
        const responseContent = getElementByClass(responseDetails, 'message-content');
        task = { ...task!, revision: 3 };
        notifyTask?.(task);
        expect(imageTaskMount('background_task')).toBe(mount);
        expect(mount.update).toHaveBeenCalled();
        expect(mount.props.task.revision).toBe(3);
        expect(getElementByClass(messageParent, 'pa-chat-image-response-details')).toBe(responseDetails);
        expect(getElementByClass(responseDetails, 'message-content')).toBe(responseContent);
        expect(responseDetails.getAttribute('open')).toBe(null);

        const secondTask = { ...task, taskId: 'background_task_2', revision: 3 };
        notifyTask?.(secondTask);
        notifyTask?.({ ...task, revision: 6 });
        notifyTask?.({ ...secondTask, revision: 4 });
        expect(imageTaskMount('background_task')).toBe(mount);
        expect(mount.unmount).not.toHaveBeenCalled();
        expect(imageTaskMountMock.mounts.filter(record => record.props.task.taskId === 'background_task'))
            .toHaveLength(1);
        expect(getElementsByClass(containerEl, 'pa-chat-image-task-card-root')
            .map(item => item.getAttribute('data-task-id'))).toEqual(['background_task', 'background_task_2']);
        expect(getElementsByClass(containerEl, 'pa-chat-image-response-details')).toHaveLength(1);
        responseDetails.open = true;
        responseDetails.dispatchEvent('toggle');
        await flushPromises();
        expect(allText(messageParent)).toContain('Image request is running.');
        expect(allText(messageParent)).not.toContain('Watercolor paper is textured.');
        expect(editor.value).toBe(draftBeforeCompletion);
        expect(streamCalls[1].prompt).toContain('Tell me about watercolor paper');
        streamCalls[1].resolve();
        for (let i = 0; i < 5; i++) await flushPromises();
        expect(allText(getElementByClass(responseDetails, 'message-content')))
            .toBe('Image request is running.');
        expect(editor.value).toBe(draftBeforeCompletion);
        await view.onClose();
    });

    it('reads completed message actions after an image card mounts without another task event', async () => {
        const manager = new ChatHistoryManager({
            store: new MemoryChatHistoryStore(), generateId: () => 'image-before-message-completion',
        });
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        let notifyTask: ((task: ImageGenerationTask) => void) | undefined;
        Object.assign(plugin, {
            confirmImageGenerationFirstUse: async () => true,
            imageGenerationService: {
                list: async () => [],
                subscribe: (listener: (task: ImageGenerationTask) => void) => {
                    notifyTask = listener;
                    return () => { notifyTask = undefined; };
                },
                submit: async (request: ImageGenerationSubmitInput) => {
                    notifyTask?.({
                        schemaVersion: 1, taskId: 'image_finishes_first', operationId: request.operationId,
                        conversationId: request.conversationId, stableMessageId: request.stableMessageId,
                        createdAt: '2026-10-20T00:00:00.000Z', updatedAt: '2026-10-20T00:00:00.000Z', revision: 1,
                        request: { userPrompt: request.userPrompt, submittedPrompt: request.submittedPrompt,
                            operation: request.operation, model: 'wan2.7-image', count: 1, inputRefs: [] },
                        connection: { mode: 'inherit-chat', endpointIdentity: 'https://example.invalid',
                            credentialSlot: 'chat', revision: 0 },
                        state: 'completed', outputs: [],
                    });
                    return { taskId: 'image_finishes_first' };
                },
            },
        });
        await view.onOpen();
        view.prefillComposer('@CreateImage 蓝色纸鹤');
        getElementByClass(containerEl, 'send-button-visible').click();
        await waitForStreamCallCount(streamCalls, 1);
        await streamCalls[0].options.createImage!.submit({ prompt: '蓝色纸鹤',
            operation: 'generate', count: 1, referenceImageRefs: [] });
        const mount = imageTaskMount('image_finishes_first');
        expect(mount.props.task.state).toBe('completed');
        const getMessageActions = mount.props.getMessageActions;
        expect(getMessageActions().map(action => action.id)).toEqual(['message-action:copy']);
        const updatesBeforeMessageCompletion = mount.update.mock.calls.length;
        streamCalls[0].onChunk('The requested image is ready.');
        streamCalls[0].resolve();
        await waitForTurnCompletion(view);
        expect(mount.update).toHaveBeenCalledTimes(updatesBeforeMessageCompletion);
        expect(getMessageActions().map(action => action.id)).toEqual(expect.arrayContaining([
            'message-action:copy', 'message-action:file-plus', 'message-action:share-2', 'message-action:trash-2',
        ]));
        const card = mount.container as unknown as MockElement;
        expect(getElementByClass(card.parentElement!, 'message-action-toolbar').hidden).toBe(true);
        getMessageActions().find(action => action.id === 'message-action:share-2')!.run();
        expect(mockShareCardModalOpen).toHaveBeenCalledTimes(1);
        await view.onClose();
    });

    it('forwards current image-task message capabilities and interrupted-message retry', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'interrupted-image-response' });
        await manager.initialize();
        let conversation = await manager.startConversation('Interrupted image request');
        conversation = await manager.recordTurn({
            conversationId: conversation.id, turnIndex: 0, conversation,
            userPrompt: 'Interrupted image request',
            entry: { kind: 'history',
                user: {
                    role: 'user', content: 'Interrupted image request',
                    hostProvenance: { version: 1, messageId: 'interrupted_image_message', kind: 'ordinary_user_statement' },
                },
                assistant: {
                    role: 'assistant', content: 'Partial image answer', shareCardEligible: false,
                    agentExecution: { runId: 'interrupted-image', state: 'running' },
                } },
        });
        await manager.setActiveConversationId(conversation.id);
        let task: ImageGenerationTask = {
            schemaVersion: 1, taskId: 'interrupted_image_task', operationId: 'interrupted_operation',
            conversationId: conversation.id, stableMessageId: 'interrupted_image_message',
            createdAt: '2026-09-18T00:00:00.000Z', updatedAt: '2026-09-18T00:00:00.000Z', revision: 1,
            request: { userPrompt: 'Interrupted image request', submittedPrompt: 'SUBMITTED IMAGE REQUEST',
                operation: 'generate', model: 'wan2.7-image', count: 1, inputRefs: [] },
            connection: { mode: 'inherit-chat', endpointIdentity: 'https://dashscope.aliyuncs.com',
                credentialSlot: 'chat', revision: 0 },
            state: 'completed', outputs: [{ outputId: 'output_1', providerOrdinal: 0, saveState: 'saved',
                assetRef: { assetId: 'interrupted_image', contentHash: 'a'.repeat(64) } }],
        };
        let notifyTask: ((updated: ImageGenerationTask) => void) | undefined;
        const resumeImageTask = jest.fn(async () => undefined);
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        Object.assign(plugin, { imageGenerationService: {
            list: async (conversationId: string) => conversationId === conversation.id ? [task] : [],
            subscribe: (listener: (updated: ImageGenerationTask) => void) => {
                notifyTask = listener; return () => { notifyTask = undefined; };
            },
            resume: resumeImageTask,
        } });
        await view.onOpen();
        for (let index = 0; index < 5
            && !imageTaskMountMock.mounts.length; index++) {
            await flushPromises();
        }
        const mount = imageTaskMount('interrupted_image_task');
        const card = mount.container as unknown as MockElement;
        const footer = getElementByClass(card.parentElement!, 'message-action-toolbar');
        expect(footer.hidden).toBe(true);
        expect(footer.classList.contains('pa-chat-image-response-actions')).toBe(true);
        const sourceCopy = getButtonByClass(footer, 'copy-message-button');
        const copyAction = mount.props.getMessageActions().find(action => action.id === 'message-action:copy')!;
        expect(copyAction.disabled).toBe(false);
        sourceCopy.disabled = true;
        // This read occurs when More opens, after the task was rendered.
        expect(copyAction.disabled).toBe(true);
        expect(mockStreamLLM).not.toHaveBeenCalled();
        task = { ...task, revision: 2 };
        notifyTask?.(task);
        expect(imageTaskMount('interrupted_image_task')).toBe(mount);
        const retryAction = mount.props.getMessageActions().find(action => action.id === 'message-action:rotate-cw')!;
        expect(retryAction.label).toBe('Retry message');
        expect(retryAction.disabled).toBe(false);
        retryAction.run();
        await waitForStreamCallCount(streamCalls, 1);
        expect(streamCalls[0].prompt).toContain('Continue the interrupted task from the safe conversation history.');
        expect(streamCalls[0].prompt).toContain('Original goal: Interrupted image request');
        expect(resumeImageTask).not.toHaveBeenCalled();
        streamCalls[0].resolve();
        await waitForTurnCompletion(view);
        await view.onClose();
    });

    it('shows retained plain regeneration options and lets the user correct them after switching image services', async () => {
        const manager = new ChatHistoryManager({ store: new MemoryChatHistoryStore(), generateId: () => 'plain-regeneration' });
        await manager.initialize();
        await manager.startConversation('A red bird');
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        const task: ImageGenerationTask = {
            schemaVersion: 1, taskId: 'prior_openai_task', operationId: 'prior_operation',
            conversationId: 'plain-regeneration', stableMessageId: 'prior_message',
            createdAt: '2026-09-18T00:00:00.000Z', updatedAt: '2026-09-18T00:00:00.000Z', revision: 1,
            request: { userPrompt: 'A red bird', submittedPrompt: 'A red bird', operation: 'generate',
                model: 'gpt-image-2.5-flare', count: 5, inputRefs: [] },
            connection: { mode: 'inherit-chat', endpointIdentity: 'https://api.openai.com/v1',
                credentialSlot: 'openai-key', revision: 1, connectionId: 'prior-openai', providerId: 'openai',
                adapter: 'openai-image', credentialRevision: 1, requestIdentity: 'prior-openai-identity' },
            state: 'completed', outputs: [],
        };
        const connection: ImageGenerationConnection = {
            mode: 'inherit-chat', baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
            synchronousEndpoint: 'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation',
            asynchronousEndpoint: 'https://dashscope.aliyuncs.com/api/v1/services/aigc/image-generation/generation',
            tasksEndpoint: 'https://dashscope.aliyuncs.com/api/v1/tasks', credentialSlot: 'wan-key', revision: 1,
            connectionId: 'current-wan', providerId: 'dashscope-cn', adapter: 'wan', model: 'wan2.7-image',
        };
        const submit = jest.fn(async (_request?: unknown) => ({ taskId: 'new_wan_task' }));
        Object.assign(plugin, { captureImageGenerationConnection: () => connection,
            imageGenerationService: { list: async () => [task], subscribe: () => () => undefined, submit },
            confirmImageGenerationFirstUse: async () => true });
        await view.onOpen();
        for (let index = 0; index < 5 && !imageTaskMountMock.mounts.length; index++) await flushPromises();
        imageTaskMount(task.taskId).props.actions.regenerate();

        const textArea = getTextArea(containerEl);
        const draft = (view as unknown as { composerDraft: ComposerDraft<MessageImage> }).composerDraft;
        getButtonByClass(containerEl, 'pa-chat-image-options-button').click();
        const model = getElementByClass(containerEl, 'pa-chat-create-image-model-select') as MockElement & { onchange(): void };
        const count = getElementByClass(containerEl, 'pa-chat-create-image-count-select') as MockElement & { onchange(): void };
        expect(model.value).toBe('gpt-image-2.5-flare');
        expect(count.value).toBe('5');
        expect(model.disabled).toBe(false);
        expect(count.disabled).toBe(false);
        getElementByClass(containerEl, 'send-button-visible').click();
        await flushPromises();
        expect(submit).not.toHaveBeenCalled();
        expect(streamCalls).toHaveLength(0);
        expect(draft.snapshot(textArea.value).imageIntent?.generationOptions)
            .toMatchObject({ model: 'gpt-image-2.5-flare', count: 5 });

        model.value = 'wan2.7-image-pro';
        model.onchange();
        count.value = '3';
        count.onchange();
        getElementByClass(containerEl, 'send-button-visible').click();
        await waitForStreamCallCount(streamCalls, 1);
        await streamCalls[0].options.createImage!.submit({ prompt: 'A red bird', operation: 'generate',
            count: 3, totalCount: 3, referenceImageRefs: [] });
        expect(submit).toHaveBeenCalledWith(expect.objectContaining({ model: 'wan2.7-image-pro', count: 3 }));
        expect(connection.model).toBe('wan2.7-image');
        streamCalls[0].resolve();
        await flushPromises();
        await view.onClose();
    });

    it('regenerates from the prior submitted prompt and preserves its source lineage', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'regenerate-image-conversation' });
        await manager.initialize();
        await manager.startConversation('Create a featured image');
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        const inputLineage = {
            schemaVersion: 1 as const,
            completeness: 'complete' as const,
            dependencies: [{ kind: 'vault' as const, path: 'notes/original.md', via: 'note' as const }],
        };
        const task: ImageGenerationTask = {
            schemaVersion: 1, taskId: 'regenerate_source_task', operationId: 'old_operation',
            conversationId: 'regenerate-image-conversation', stableMessageId: 'old_message',
            createdAt: '2026-09-18T00:00:00.000Z', updatedAt: '2026-09-18T00:00:00.000Z', revision: 1,
            request: {
                userPrompt: 'Create a featured image', submittedPrompt: 'PRIOR-SUBMITTED-SENTINEL',
                operation: 'generate', model: 'wan2.7-image-pro', count: 2, inputRefs: [],
                attachmentPathHint: 'attachments/ai',
                inputLineage: completeInputLineage([
                    { kind: 'user-text', messageId: 'old_message' },
                    { kind: 'vault', path: 'notes/original.md', via: 'note' },
                ]),
                promptOrigin: { kind: 'selection', displayName: 'original.md', path: 'notes/original.md',
                    selection: { from: 4, to: 18 }, inputLineage },
            },
            connection: { mode: 'inherit-chat', endpointIdentity: 'https://dashscope.aliyuncs.com',
                credentialSlot: 'chat', revision: 0 },
            state: 'completed', outputs: [],
        };
        const submit = jest.fn(async (_request?: unknown) => ({ taskId: 'regenerated_task' }));
        const prepare = jest.fn(async () => 'UNEXPECTED-REPREPARATION');
        let notifyTask: ((updated: ImageGenerationTask) => void) | undefined;
        Object.assign(plugin, { imageGenerationService: {
            list: async () => [task], subscribe: (listener: (updated: ImageGenerationTask) => void) => {
                notifyTask = listener; return () => { notifyTask = undefined; };
            }, submit,
            getSourceReceipt: () => () => true,
        }, prepareFeaturedImagePrompt: prepare, confirmImageGenerationFirstUse: async () => true });
        await view.onOpen();
        for (let index = 0; index < 5
            && !imageTaskMountMock.mounts.length; index++) {
            await flushPromises();
        }
        const secondTask = { ...task, taskId: 'regenerate_source_task_2' };
        notifyTask?.(secondTask);
        notifyTask?.({ ...task, revision: 2 });
        notifyTask?.({ ...secondTask, revision: 2 });
        expect(getElementsByClass(containerEl, 'pa-chat-image-task-card-root')
            .map(card => card.getAttribute('data-task-id')))
            .toEqual(['regenerate_source_task', 'regenerate_source_task_2']);
        const textArea = getTextArea(containerEl);
        const draft = (view as unknown as { composerDraft: ComposerDraft<MessageImage> }).composerDraft;
        const regenerate = imageTaskMount('regenerate_source_task').props.actions.regenerate;
        textArea.value = 'Unsent follow-up';
        regenerate();
        expect(textArea.value).toBe('Unsent follow-up');
        expect(allText(getElementByClass(containerEl, 'pa-chat-composer-hint')))
            .toContain('Finish or clear the current draft before regenerating.');
        textArea.value = '';
        regenerate();
        const intent = draft.snapshot(textArea.value).imageIntent;
        expect(textArea.value).toBe('PRIOR-SUBMITTED-SENTINEL');
        expect(intent).toMatchObject({
            preparedPrompt: 'PRIOR-SUBMITTED-SENTINEL',
            reusePreparedPrompt: true,
            promptOrigin: task.request.promptOrigin,
            generationOptions: { model: 'wan2.7-image-pro', count: 2, attachmentPathHint: 'attachments/ai' },
        });

        getElementByClass(containerEl, 'send-button-visible').click();
        await waitForStreamCallCount(streamCalls, 1);
        await streamCalls[0].options.createImage!.submit({ prompt: 'agent rephrasing',
            operation: 'generate', count: 2, totalCount: 2, referenceImageRefs: [] });
        expect(prepare).not.toHaveBeenCalled();
        expect(submit).toHaveBeenCalledWith(expect.objectContaining({
            userPrompt: 'PRIOR-SUBMITTED-SENTINEL',
            submittedPrompt: 'PRIOR-SUBMITTED-SENTINEL',
            model: 'wan2.7-image-pro',
            count: 2,
            promptOrigin: task.request.promptOrigin,
        }));
        expect((submit.mock.calls[0][0] as { inputLineage?: { completeness: string; dependencies: unknown[] } }).inputLineage)
            .toMatchObject({ completeness: 'complete' });
        expect((submit.mock.calls[0][0] as { inputLineage?: { dependencies: unknown[] } }).inputLineage?.dependencies)
            .toEqual(expect.arrayContaining(task.request.inputLineage!.dependencies));
        const regenerateReceipt = (submit.mock.calls[0][0] as { isSourceCurrent?: () => boolean }).isSourceCurrent;
        expect(regenerateReceipt?.()).toBe(true);
        streamCalls[0].resolve();
        await flushPromises();
        expect(regenerateReceipt?.()).toBe(true);
        await view.onClose();
    });

    it('keeps scoped image action failures current across copy, preview, and Pagelet handoff', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'scoped-image-conversation' });
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        let task: ImageGenerationTask | undefined;
        let notifyTask: ((updated: ImageGenerationTask) => void) | undefined;
        let sourceCurrent = true;
        let finishPreview!: (lease: Awaited<ReturnType<ImageAssetService['resolveVariant']>>) => void;
        const releasePreview = jest.fn();
        const createUrl = jest.spyOn(URL, 'createObjectURL').mockReturnValue('blob:scoped-preview');
        const clipboardWrite = jest.fn(async () => undefined);
        const pendingConversions: Array<() => void> = [];
        const decodedImage = {
            naturalWidth: 1, naturalHeight: 1,
            onload: null as (() => void) | null,
            onerror: null as (() => void) | null,
            set src(value: string) { if (value) queueMicrotask(() => this.onload?.()); },
        };
        const canvas = {
            width: 0, height: 0,
            getContext: () => ({ drawImage: jest.fn() }),
            toBlob: (callback: (blob: Blob | null) => void) => {
                pendingConversions.push(() => callback(new Blob(['png'], { type: 'image/png' })));
            },
        };
        const copyDocument = {
            defaultView: { ClipboardItem: class { constructor(_items: Record<string, Blob>) { } },
                navigator: { clipboard: { write: clipboardWrite } } },
            createElement: (tag: string) => tag === 'img' ? decodedImage : canvas,
        };
        installObsidianDocumentHelpers(copyDocument);
        const getVersionForOutput = jest.fn(async () => null);
        Object.assign(plugin, { imageAssetService: { resolveVariant: jest.fn(() => new Promise(resolve => {
            finishPreview = resolve;
        })) }, imageGenerationService: {
            list: async (conversationId: string) => task?.conversationId === conversationId ? [task] : [],
            subscribe: (listener: (updated: ImageGenerationTask) => void) => {
                notifyTask = listener; return () => { notifyTask = undefined; };
            },
            canDeliverTask: () => sourceCurrent,
            getVersionForOutput,
            readOutput: async () => ({ bytes: new Uint8Array([0xff, 0xd8, 0xff]).buffer,
                mime: 'image/jpeg', filename: 'scoped.jpg' }),
            submit: async (request: ImageGenerationSubmitInput) => {
                task = { schemaVersion: 1, taskId: 'scoped_image_task', operationId: request.operationId,
                    conversationId: request.conversationId, stableMessageId: request.stableMessageId,
                    createdAt: '2026-09-18T00:00:00.000Z', updatedAt: '2026-09-18T00:00:00.000Z', revision: 1,
                    requiresSourceReceipt: true,
                    request: { userPrompt: request.userPrompt, submittedPrompt: 'DERIVED_NOTE_SENTINEL',
                        operation: request.operation, model: 'wan2.7-image', count: 1, inputRefs: [] },
                    connection: { mode: 'inherit-chat', endpointIdentity: 'https://dashscope.aliyuncs.com',
                        credentialSlot: 'chat', revision: 0 }, state: 'running', outputs: [] };
                notifyTask?.(task);
                return { taskId: task.taskId };
            },
        }, confirmImageGenerationFirstUse: async () => true });
        try {
            await view.onOpen();
            view.prefillComposer('@CreateImage 一只蓝色纸鹤');
            getElementByClass(containerEl, 'send-button-visible').click();
            for (let i = 0; i < 5; i++) await flushPromises();
            await streamCalls[0].options.createImage!.submit({ prompt: '一只蓝色纸鹤',
                operation: 'generate', count: 1, referenceImageRefs: [] });
            task = { ...task!, state: 'completed', revision: 2, outputs: [{ outputId: 'output_0', providerOrdinal: 0,
                saveState: 'saved', assetRef: { assetId: 'scoped_image', contentHash: 'a'.repeat(64) } }] };
            notifyTask?.(task);
            const mount = imageTaskMount('scoped_image_task');
            const output = task.outputs[0];
            expect(mount.props.canDeliverOutputs).toBe(true);
            const previewPromise = mount.props.actions.resolvePreview(output);
            const copy = () => mount.props.actions.copy(output, copyDocument as unknown as Document);
            copy();
            await flushPromises();
            expect(pendingConversions).toHaveLength(1);
            pendingConversions.shift()?.();
            await flushPromises();
            expect(clipboardWrite).toHaveBeenCalledTimes(1);
            copy();
            await flushPromises();
            expect(pendingConversions).toHaveLength(1);
            sourceCurrent = false;
            pendingConversions.shift()?.();
            await flushPromises();
            expect(clipboardWrite).toHaveBeenCalledTimes(1);
            expect(visibleChatNotificationByText(containerEl, 'Image copy unavailable.')).toHaveLength(1);
            createUrl.mockClear();
            finishPreview({ blob: new Blob(['preview']), mime: 'image/png', width: 1, height: 1,
                persistent: false, release: releasePreview });
            await flushPromises();
            expect(await previewPromise).toBe(null);
            expect(createUrl).not.toHaveBeenCalled();
            expect(releasePreview).toHaveBeenCalledTimes(1);
            notifyTask?.(task);
            expect(mount.props.canDeliverOutputs).toBe(false);
            streamCalls[0].resolve();
            await flushPromises();
            sourceCurrent = true;
            copy();
            await flushPromises();
            expect(pendingConversions).toHaveLength(1);
            await expect(view.preparePageletHandoff(createPageletHandoffContext()))
                .resolves.toEqual({ status: 'prepared' });
            sourceCurrent = false;
            pendingConversions.shift()?.();
            await flushPromises();
            expect(visibleChatNotificationByText(containerEl, 'Image copy unavailable.')).toHaveLength(0);
        } finally {
            await view.onClose();
            createUrl.mockRestore();
        }
    });

    it('recovers an accepted image task when its Chat reply failed before turn persistence', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'accepted-before-reply' });
        let task: ImageGenerationTask | undefined;
        let storedTask: Promise<void> | undefined;
        const imageGenerationService = {
            list: (conversationId: string) => store.listImageGenerationTasks(conversationId),
            subscribe: () => () => undefined,
            submit: async (request: ImageGenerationSubmitInput) => {
                const prepared: ImageGenerationTask = {
                    schemaVersion: 1, taskId: 'accepted_task', operationId: request.operationId,
                    conversationId: request.conversationId, stableMessageId: request.stableMessageId,
                    createdAt: '2026-09-18T00:00:00.000Z', updatedAt: '2026-09-18T00:00:00.000Z', revision: 0,
                    request: { userPrompt: request.userPrompt, submittedPrompt: request.submittedPrompt,
                        operation: request.operation, model: 'wan2.7-image', count: request.count, inputRefs: [] },
                    connection: { mode: 'inherit-chat', endpointIdentity: 'https://dashscope.aliyuncs.com',
                        credentialSlot: 'chat', revision: 0 },
                    state: 'prepared', outputs: [],
                };
                storedTask = (async () => {
                    await store.putImageGenerationTask(prepared);
                    const claimed = await store.claimImageGenerationSubmission(prepared.taskId, 0, prepared.updatedAt);
                    task = { ...claimed!, state: 'running', revision: 2, providerTaskId: 'wan_synthetic' };
                    await store.putImageGenerationTask(task, 1);
                })();
                await storedTask;
                return { taskId: prepared.taskId };
            },
        };
        const first = createView({ chatHistoryManager: manager });
        Object.assign(first.plugin, { imageGenerationService, confirmImageGenerationFirstUse: async () => true });
        await first.view.onOpen();
        first.view.prefillComposer('@CreateImage 蓝色纸鹤');
        getElementByClass(first.containerEl, 'send-button-visible').click();
        await flushPromises();
        await streamCalls[0].options.createImage!.submit({ prompt: '蓝色纸鹤',
            operation: 'generate', count: 1, referenceImageRefs: [] });
        for (let i = 0; i < 10 && !storedTask; i++) await flushPromises();
        expect(storedTask).toBeDefined();
        await storedTask;
        for (let i = 0; i < 5; i++) await flushPromises();
        expect(task).toBeDefined();
        streamCalls[0].reject(new Error('Chat transport failed'));
        for (let i = 0; i < 5; i++) await flushPromises();
        expect(getElementByClass(first.containerEl, 'pa-chat-image-task-card-root').getAttribute('data-task-id'))
            .toBe('accepted_task');
        expect(imageTaskMount('accepted_task').props.task.providerTaskId).toBe('wan_synthetic');
        expect(await store.getConversation('accepted-before-reply')).not.toBeNull();
        expect(await store.getTurns('accepted-before-reply')).toEqual([
            expect.objectContaining({ assistant: expect.objectContaining({
                agentExecution: expect.objectContaining({ state: 'failed' }),
            }) }),
        ]);
        await first.view.onClose();

        const restored = createView({ chatHistoryManager: manager });
        Object.assign(restored.plugin, { imageGenerationService, confirmImageGenerationFirstUse: async () => true });
        await restored.view.onOpen();
        for (let i = 0; i < 5; i++) await flushPromises();
        expect(getElementByClass(restored.containerEl, 'pa-chat-image-task-card-root').getAttribute('data-task-id'))
            .toBe('accepted_task');
        expect(imageTaskMount('accepted_task').props.task.request.userPrompt).toBe('蓝色纸鹤');
        expect(allText(restored.containerEl)).toContain('蓝色纸鹤');
        await restored.view.onClose();
    });

    it.each([
        ['@blog2ghost 将当前笔记发布到ghost平台', '将当前笔记发布到ghost平台'],
        ['@blog2ghost', ''],
    ])('binds the consumed %s command to the submission note without activating later messages', async (request, visibleText) => {
        const manager = new ChatHistoryManager({ store: new MemoryChatHistoryStore(), generateId: () => 'ghost-conversation' });
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager, withMarkdownLeaf: true });
        const createBinding = jest.fn<NonNullable<ChatHost['createGhostPublishingBinding']>>(request => ({
            conversationId: request.conversationId, stableMessageId: request.stableMessageId,
            submit: async () => ({ status: 'prepared', executionState: 'succeeded', operationId: 'synthetic-operation' }),
        }));
        Object.assign(plugin, { createGhostPublishingBinding: createBinding });
        await view.onOpen();
        view.prefillComposer(request);
        const ghostIntent = getElementByClass(containerEl, 'pa-chat-ghost-intent');
        expect(ghostIntent.hidden).toBe(false);
        expect(allText(ghostIntent)).toContain('Ghost publishing');
        expect(getTextArea(containerEl).value).toBe(visibleText);
        getElementByClass(containerEl, 'send-button-visible').click();
        plugin.app.workspace.getActiveFile.mockReturnValue({ path: 'Other.md', basename: 'Other', extension: 'md' });
        for (let index = 0; index < 5; index++) await flushPromises();
        expect(createBinding).toHaveBeenCalledTimes(1);
        expect(createBinding.mock.calls[0][0]).toMatchObject({ capturedPath: '0.unsorted/Dog.md',
            userText: request, conversationId: 'ghost-conversation' });
        expect(streamCalls[0].options.ghostPublishing).toBeDefined();
        expect(streamCalls[0].options.writingRequest).toBeUndefined();
        streamCalls[0].resolve();
        await flushPromises();
        expect(ghostIntent.hidden).toBe(true);
        view.prefillComposer('继续讨论这篇笔记');
        getElementByClass(containerEl, 'send-button-visible').click();
        for (let index = 0; index < 5; index++) await flushPromises();
        expect(createBinding).toHaveBeenCalledTimes(1);
        expect(streamCalls[1].options.ghostPublishing).toBeUndefined();
        streamCalls[1].resolve();
        await flushPromises();
        await view.onClose();
    });

    it('consumes a complete Ghost command after composition and preserves the remaining text until deselected', async () => {
        const { view, plugin, containerEl } = createView();
        Object.assign(plugin, { createGhostPublishingBinding: jest.fn() });
        await view.onOpen();
        const ghostIntent = getElementByClass(containerEl, 'pa-chat-ghost-intent');
        const area = getTextArea(containerEl);
        expect(ghostIntent.hidden).toBe(true);

        for (const text of ['@blog2ghosted', 'publish @blog2ghost']) {
            area.value = text;
            area.dispatchEvent('input');
            expect(ghostIntent.hidden).toBe(true);
            expect(area.value).toBe(text);
        }

        area.dispatchEvent('compositionstart');
        area.value = '@blog2ghost';
        area.dispatchEvent('input');
        expect(area.value).toBe('@blog2ghost');
        expect(ghostIntent.hidden).toBe(true);
        area.dispatchEvent('compositionend');
        expect(area.value).toBe('');
        expect(ghostIntent.hidden).toBe(false);
        expect(allText(ghostIntent)).toBe('Ghost publishing');
        expect(getElementByClass(containerEl, 'send-button-visible').disabled).toBe(false);

        area.value = '@Blog2Ghost publish this note';
        Object.assign(area, { selectionStart: area.value.length, selectionEnd: area.value.length });
        area.dispatchEvent('input');
        expect(area.value).toBe('publish this note');
        expect(area).toMatchObject({ selectionStart: area.value.length, selectionEnd: area.value.length });
        expect(ghostIntent.hidden).toBe(false);

        area.value = 'publish a different note';
        area.dispatchEvent('input');
        expect(ghostIntent.hidden).toBe(false);
        getButtonByClass(ghostIntent, 'pa-chat-icon-button').click();
        expect(ghostIntent.hidden).toBe(true);
        expect(area.value).toBe('publish a different note');
        area.value = '';
        area.dispatchEvent('input');
        expect(ghostIntent.hidden).toBe(true);
        await view.onClose();
    });

    it('completes @blog2ghost including its digit, respects composition, and refuses the mobile entry', async () => {
        const { view, plugin, containerEl } = createView();
        Object.assign(plugin, { createGhostPublishingBinding: jest.fn() });
        await view.onOpen();
        const area = getTextArea(containerEl);
        area.value = '@blog2';
        Object.assign(area, { selectionStart: 6, selectionEnd: 6,
            setRangeText: (replacement: string, start: number, end: number) => {
                area.value = `${area.value.slice(0, start)}${replacement}${area.value.slice(end)}`;
                Object.assign(area, { selectionStart: start + replacement.length, selectionEnd: start + replacement.length });
            } });
        area.dispatchEvent('input');
        const actions = getElementByClass(containerEl, 'pa-chat-action-typeahead');
        expect(actions.hidden).toBe(false);
        area.dispatchEvent('compositionstart');
        expect(actions.hidden).toBe(true);
        area.dispatchEvent('compositionend');
        area.dispatchEvent('input');
        getButtonByText(actions, 'blog2ghost').click();
        expect(area.value).toBe('');
        expect(getElementByClass(containerEl, 'pa-chat-ghost-intent').hidden).toBe(false);
        expect(streamCalls).toHaveLength(0);
        area.value = '发布当前笔记 @blog2';
        Object.assign(area, { selectionStart: area.value.length, selectionEnd: area.value.length });
        area.dispatchEvent('input');
        expect(actions.hidden).toBe(true);
        getButtonByClass(getElementByClass(containerEl, 'pa-chat-ghost-intent'), 'pa-chat-icon-button').click();
        const before = { desktop: Platform.isDesktop, mobile: Platform.isMobile };
        try {
            Platform.isDesktop = false; Platform.isMobile = true;
            area.value = '';
            area.dispatchEvent('input');
            view.prefillComposer('@blog2ghost 发布当前笔记');
            expect(getElementByClass(containerEl, 'pa-chat-ghost-intent').hidden).toBe(true);
            getElementByClass(containerEl, 'send-button-visible').click();
            await flushPromises();
            expect(streamCalls).toHaveLength(0);
            expect(allText(containerEl)).toContain('desktop');
        } finally { Platform.isDesktop = before.desktop; Platform.isMobile = before.mobile; }
        await view.onClose();
    });

    it('retries @blog2ghost with its own captured note after a new conversation shifts active turn ids', async () => {
        let nextConversation = 0;
        const manager = new ChatHistoryManager({ store: new MemoryChatHistoryStore(), generateId: () => `ghost-retry-${++nextConversation}` });
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager, withMarkdownLeaf: true });
        const createBinding = jest.fn<NonNullable<ChatHost['createGhostPublishingBinding']>>(request => ({
            conversationId: request.conversationId, stableMessageId: request.stableMessageId,
            submit: async () => ({ status: 'prepared', executionState: 'succeeded', operationId: 'synthetic-operation' }),
        }));
        Object.assign(plugin, { createGhostPublishingBinding: createBinding });
        await view.onOpen();
        // Native value assignment does not emit input; the legacy mock setter does.
        const area = getTextArea(containerEl);
        Object.defineProperty(area, 'value', { configurable: true, writable: true, value: '' });
        getButtonByText(containerEl, 'New Chat').click();
        for (let index = 0; index < 5; index++) await flushPromises();
        for (const [index, path] of ['B.md', 'C.md'].entries()) {
            plugin.app.workspace.getActiveFile.mockReturnValue({ path, basename: path.slice(0, -3), extension: 'md' });
            view.prefillComposer('@blog2ghost 发布当前笔记');
            getElementByClass(containerEl, 'send-button-visible').click();
            for (let flush = 0; flush < 5; flush++) await flushPromises();
            if (index === 0) streamCalls[index].resolve();
            else streamCalls[index].reject(new Error('offline'));
            for (let flush = 0; flush < 5; flush++) await flushPromises();
        }
        expect(getTextArea(containerEl).value).toBe('发布当前笔记');
        expect(getElementByClass(containerEl, 'pa-chat-ghost-intent').hidden).toBe(false);
        plugin.app.workspace.getActiveFile.mockReturnValue({ path: 'Later.md', basename: 'Later', extension: 'md' });
        getElementByClass(containerEl, 'retry-message-button').click();
        for (let index = 0; index < 5; index++) await flushPromises();
        expect(createBinding.mock.calls.map(([request]) => request.capturedPath)).toEqual(['B.md', 'C.md', 'C.md']);
        streamCalls[2].resolve();
        await flushPromises();
        await view.onClose();
    });

    it('keeps @CreateImage selection separate from IME confirmation and #skill completion', async () => {
        const { view, plugin, containerEl } = createView();
        Object.assign(plugin, { imageGenerationService: { list: async () => [], subscribe: () => () => undefined } });
        await view.onOpen();
        const area = getTextArea(containerEl);
        area.value = '@Cre';
        Object.assign(area, { selectionStart: 4, selectionEnd: 4,
            setRangeText: (replacement: string, start: number, end: number) => {
                area.value = `${area.value.slice(0, start)}${replacement}${area.value.slice(end)}`;
                Object.assign(area, { selectionStart: start + replacement.length, selectionEnd: start + replacement.length });
            } });
        area.dispatchEvent('input');
        const imageCandidates = getElementByClass(containerEl, 'pa-chat-action-typeahead');
        expect(imageCandidates.hidden).toBe(false);
        getElementByClass(containerEl, 'pa-chat-input').dispatchEvent('focusout', { relatedTarget: null });
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(imageCandidates.hidden).toBe(true);
        area.value = '@Cre';
        Object.assign(area, { selectionStart: 4, selectionEnd: 4 });
        area.dispatchEvent('input');
        const enterEvent = { key: 'Enter', isComposing: false, keyCode: 13, preventDefault: jest.fn() };
        area.dispatchEvent('keydown', enterEvent);
        expect(enterEvent.preventDefault).toHaveBeenCalledTimes(1);
        expect(streamCalls).toHaveLength(0);
        expect(getElementByClass(containerEl, 'pa-chat-create-image-intent').hidden).toBe(false);
        area.value = '@Cre';
        Object.assign(area, { selectionStart: 4, selectionEnd: 4 });
        area.dispatchEvent('input');
        area.dispatchEvent('compositionstart');
        expect(imageCandidates.hidden).toBe(true);
        area.dispatchEvent('keydown', { key: 'Enter', isComposing: true, keyCode: 229, preventDefault: jest.fn() });
        expect(streamCalls).toHaveLength(0);
        area.dispatchEvent('compositionend');
        const escapeEvent = { key: 'Escape', preventDefault: jest.fn() };
        area.dispatchEvent('keydown', escapeEvent);
        expect(escapeEvent.preventDefault).toHaveBeenCalledTimes(1);
        expect(imageCandidates.hidden).toBe(true);
        area.value = '@Cre';
        Object.assign(area, { selectionStart: 4, selectionEnd: 4 });
        area.dispatchEvent('input');
        getButtonByClass(imageCandidates, 'pa-chat-action-typeahead-item').click();
        expect(area.value).toBe('');
        expect(getElementByClass(containerEl, 'pa-chat-create-image-intent').hidden).toBe(false);
        area.value = '#';
        Object.assign(area, { selectionStart: 1, selectionEnd: 1 });
        area.dispatchEvent('input');
        expect(imageCandidates.hidden).toBe(true);
        expect(getElementByClass(containerEl, 'pa-chat-skill-typeahead').hidden).toBe(false);
    });

    it('binds native Writing only after selecting its composer action', async () => {
        const { view, plugin, containerEl } = createView();
        const versions = new WritingVersionService(new MemoryChatHistoryStore());
        Object.assign(plugin, { writingVersions: versions, writingOutputProtocol: 'native',
            prepareWritingStyleForScene: jest.fn() });
        await view.onOpen();
        const area = getTextArea(containerEl);
        area.value = '@Wri';
        Object.assign(area, { selectionStart: 4, selectionEnd: 4,
            setRangeText: (replacement: string, start: number, end: number) => {
                area.value = `${area.value.slice(0, start)}${replacement}${area.value.slice(end)}`;
            } });
        area.dispatchEvent('input');
        const actions = getElementByClass(containerEl, 'pa-chat-action-typeahead');
        expect(actions.hidden).toBe(false);
        getButtonByClass(actions, 'pa-chat-action-typeahead-item').click();
        expect(area.value).toBe('');
        expect(getElementByClass(containerEl, 'pa-chat-writing-intent').hidden).toBe(false);
        area.value = '写一封邀请函';
        area.dispatchEvent('input');
        getElementByClass(containerEl, 'send-button-visible').click();
        await flushPromises();
        expect(streamCalls[0].prompt).toBe('写一封邀请函');
        expect(streamCalls[0].options.writingOutputProtocol).toBe('native');
        expect(streamCalls[0].options.writingRequest).toBeDefined();
        expect(streamCalls[0].options.writingContextHost).toBeDefined();
        expect(getElementByClass(containerEl, 'pa-chat-writing-intent').hidden).toBe(true);
        streamCalls[0].resolve();
        await flushPromises();
        await view.onClose();
        versions.dispose();
    });

    it('accepts a direct @Writing command and keeps an empty command in the draft', async () => {
        const { view, plugin, containerEl } = createView();
        const versions = new WritingVersionService(new MemoryChatHistoryStore());
        Object.assign(plugin, { writingVersions: versions, writingOutputProtocol: 'native',
            prepareWritingStyleForScene: jest.fn() });
        await view.onOpen();
        const area = getTextArea(containerEl);
        area.value = '@Writing ';
        area.dispatchEvent('input');
        expect(getElementByClass(containerEl, 'send-button-visible').disabled).toBe(true);
        area.value = '@Writing 写一封邀请函';
        area.dispatchEvent('input');
        getElementByClass(containerEl, 'send-button-visible').click();
        await flushPromises();
        expect(streamCalls[0].prompt).toBe('写一封邀请函');
        expect(streamCalls[0].options.writingRequest).toBeDefined();
        streamCalls[0].resolve();
        await flushPromises();
        await view.onClose();
        versions.dispose();
    });

    it('keeps conflicting explicit actions in the draft instead of dispatching the other action', async () => {
        const { view, plugin, containerEl } = createView();
        const versions = new WritingVersionService(new MemoryChatHistoryStore());
        const submit = jest.fn(async () => ({ taskId: 'unexpected' }));
        Object.assign(plugin, { writingVersions: versions, writingOutputProtocol: 'native',
            prepareWritingStyleForScene: jest.fn(), imageGenerationService: { submit, list: async () => [],
                subscribe: () => () => undefined } });
        await view.onOpen();
        const area = getTextArea(containerEl);
        const draft = (view as unknown as { composerDraft: ComposerDraft<MessageImage> }).composerDraft;
        draft.setImageIntent({ operation: 'generate', referenceImageRefs: [] });
        area.value = '@Writing 写一封邀请函';
        getElementByClass(containerEl, 'send-button-visible').click();
        await flushPromises();
        expect(streamCalls).toHaveLength(0);
        expect(submit).not.toHaveBeenCalled();
        expect(area.value).toBe('@Writing 写一封邀请函');
        draft.setWritingIntent();
        area.value = '@CreateImage 一只蓝色纸鹤';
        getElementByClass(containerEl, 'send-button-visible').click();
        await flushPromises();
        expect(streamCalls).toHaveLength(0);
        expect(submit).not.toHaveBeenCalled();
        expect(area.value).toBe('@CreateImage 一只蓝色纸鹤');
        versions.dispose();
    });

    it('keeps a failed Writing retry visible when its action is temporarily unavailable', async () => {
        const { view, plugin, containerEl } = createView();
        const versions = new WritingVersionService(new MemoryChatHistoryStore());
        Object.assign(plugin, { writingVersions: versions, writingOutputProtocol: 'native',
            prepareWritingStyleForScene: jest.fn() });
        await view.onOpen();
        view.prefillComposer('@Writing 写一封邀请函');
        getElementByClass(containerEl, 'send-button-visible').click();
        await flushPromises();
        streamCalls[0].reject(new Error('network failed'));
        await flushPromises();
        await flushPromises();
        const retry = getButtonByClass(containerEl, 'retry-message-button');
        Object.assign(plugin, { writingVersions: undefined });
        retry.click();
        await flushPromises();
        expect(streamCalls).toHaveLength(1);
        expect(getButtonByClass(containerEl, 'retry-message-button')).toBe(retry);
        expect(retry.disabled).toBe(false);
        expect(allText(containerEl)).toContain('写一封邀请函');
        Object.assign(plugin, { writingVersions: versions });
        retry.click();
        await flushPromises();
        expect(streamCalls).toHaveLength(2);
        expect(streamCalls[1].options.writingRequest).toBeDefined();
        streamCalls[1].resolve();
        await flushPromises();
        versions.dispose();
    });

    it('clears an explicitly selected Writing parent when its composer action is removed', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'explicit-writing-parent' });
        const versions = new WritingVersionService(store);
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        Object.assign(plugin, { writingVersions: versions, writingOutputProtocol: 'native',
            prepareWritingStyleForScene: jest.fn() });
        await view.onOpen();
        view.prefillComposer('@Writing 写一封邀请函');
        getElementByClass(containerEl, 'send-button-visible').click();
        await flushPromises();
        const first = streamCalls[0];
        first.options.onEvent?.({ version: 1, turnId: 'turn_1', seq: 10, timestamp: 1,
            kind: 'writing-artifact', runId: 'run_1', requestId: first.options.writingRequest!.requestId,
            messageId: 'invite', body: '初稿', explanation: '' });
        first.resolve();
        await waitForTurnCompletion(view);
        const parent = (await versions.list('explicit-writing-parent'))[0];
        expect(parent).toBeDefined();
        const opened: WritingVersionModal[] = [];
        const modalRoot = new MockElement('div');
        Object.assign(plugin.app.vault, { on: jest.fn(() => ({})), offref: jest.fn() });
        const renderModal = jest.spyOn(
            WritingVersionModal.prototype as unknown as { render: () => Promise<void> },
            'render',
        );
        const open = jest.spyOn(WritingVersionModal.prototype, 'open').mockImplementation(function (this: WritingVersionModal) {
            opened.push(this);
            this.contentEl = modalRoot as unknown as HTMLElement;
            this.onOpen();
        });
        try {
            getElementByClass(containerEl, 'pa-chat-writing-action').click();
            const rendering = renderModal.mock.results.at(-1)?.value;
            expect(rendering).toBeInstanceOf(Promise);
            await rendering;
            const modalHost = (opened[0] as unknown as { host: { onSelect: (version: WritingVersion) => void } }).host;
            modalHost.onSelect(parent!);
            const chip = getElementByClass(containerEl, 'pa-chat-writing-intent');
            expect(chip.hidden).toBe(false);
            walk(chip, (element) => element.tagName === 'button')!.click();
            expect(chip.hidden).toBe(true);
            expect(view.prefillComposer('@Writing 另写一封邀请函')).toBe(true);
            expect(getButtonByClass(containerEl, 'send-button-visible').disabled).toBe(false);
            getElementByClass(containerEl, 'send-button-visible').click();
            await waitForStreamCallCount(streamCalls, 2);
            expect(streamCalls[1].options.writingContextHost?.selectedParentVersionId).toBeUndefined();
            streamCalls[1].resolve();
            await waitForTurnCompletion(view);
        } finally {
            for (const modal of opened) modal.onClose();
            renderModal.mockRestore();
            open.mockRestore();
            versions.dispose();
        }
    });

    it('retries a failed Writing action with its original selected parent', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'writing-parent-retry' });
        const versions = new WritingVersionService(store);
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        Object.assign(plugin, { writingVersions: versions, writingOutputProtocol: 'native',
            prepareWritingStyleForScene: jest.fn() });
        await view.onOpen();
        view.prefillComposer('@Writing 写一封邀请函');
        getElementByClass(containerEl, 'send-button-visible').click();
        await flushPromises();
        const initial = streamCalls[0];
        initial.options.onEvent?.({ version: 1, turnId: 'turn_1', seq: 10, timestamp: 1,
            kind: 'writing-artifact', runId: 'run_1', requestId: initial.options.writingRequest!.requestId,
            messageId: 'invite', body: '初稿', explanation: '' });
        initial.resolve();
        await waitForTurnCompletion(view);
        const parent = (await versions.list('writing-parent-retry'))[0];
        expect(parent).toBeDefined();
        const opened: WritingVersionModal[] = [];
        const open = jest.spyOn(WritingVersionModal.prototype, 'open').mockImplementation(function (this: WritingVersionModal) {
            opened.push(this);
        });
        try {
            getElementByClass(containerEl, 'pa-chat-writing-action').click();
            const modalHost = (opened[0] as unknown as { host: { onSelect: (version: WritingVersion) => void } }).host;
            modalHost.onSelect(parent!);
            getTextArea(containerEl).value = '不要换个话题，写得更短';
            getTextArea(containerEl).dispatchEvent('input');
            getElementByClass(containerEl, 'send-button-visible').click();
            await waitForStreamCallCount(streamCalls, 2);
            expect(streamCalls[1].options.writingContextHost?.selectedParentVersionId).toBe(parent.id);
            streamCalls[1].reject(new Error('network failed'));
            for (let i = 0; i < 20 && !getElementsByClass(containerEl, 'retry-message-button').length; i++) await flushPromises();
            modalHost.onSelect({ ...parent, id: 'different-parent' });
            getElementByClass(containerEl, 'retry-message-button').click();
            await waitForStreamCallCount(streamCalls, 3);
            expect(streamCalls[2].options.writingContextHost?.selectedParentVersionId).toBe(parent.id);
            streamCalls[2].resolve();
            await flushPromises();
        } finally {
            open.mockRestore();
            versions.dispose();
        }
    });

    it.each([false, true])('resumes an interrupted Writing action after reload (selected parent=%s)', async (withParent) => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'writing-reload' });
        await manager.initialize();
        const versions = new WritingVersionService(store);
        let conversation = await manager.startConversation('Writing task');
        const parent = withParent ? await versions.create({
            requestId: 'parent_request', messageId: 'parent_message', conversationId: conversation.id,
            turnIndex: 0, text: 'Earlier draft', images: [],
        }) : undefined;
        if (parent) conversation = await manager.recordTurn({
            conversationId: conversation.id, turnIndex: 0, conversation, userPrompt: 'Earlier draft',
            entry: { kind: 'history', user: { role: 'user', content: 'Earlier draft' },
                assistant: { role: 'assistant', content: 'Earlier draft', writingVersionId: parent.id } },
        });
        const turnIndex = parent ? 1 : 0;
        const action = { kind: 'writing' as const, ...(parent ? { parentVersionId: parent.id } : {}) };
        await manager.recordTurn({
            conversationId: conversation.id, turnIndex, conversation, userPrompt: 'Write an invitation',
            entry: { kind: 'history', user: { role: 'user', content: 'Write an invitation', writingAction: action },
                assistant: { role: 'assistant', content: '', shareCardEligible: false,
                    agentExecution: { runId: 'interrupted-writing', state: 'running' } } },
        });
        expect((await store.getTurns(conversation.id))[turnIndex].user.writingAction).toEqual(action);

        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        Object.assign(plugin, { writingVersions: versions, writingOutputProtocol: 'native',
            prepareWritingStyleForScene: jest.fn() });
        await view.onOpen();
        for (let i = 0; i < 12 && !getElementsByClass(containerEl, 'retry-message-button').length; i++) await flushPromises();
        getButtonByClass(containerEl, 'retry-message-button').click();
        await waitForStreamCallCount(streamCalls, 1);
        expect(streamCalls).toHaveLength(1);
        expect(streamCalls[0].options.writingRequest).toBeDefined();
        expect(streamCalls[0].options.writingContextHost?.selectedParentVersionId).toBe(parent?.id);
        streamCalls[0].resolve();
        await waitForTurnCompletion(view);
        expect(view.prefillComposer('An ordinary follow-up')).toBe(true);
        getElementByClass(containerEl, 'send-button-visible').click();
        await waitForStreamCallCount(streamCalls, 2);
        expect(streamCalls[1].options.writingRequest).toBeUndefined();
        streamCalls[1].resolve();
        await flushPromises();
        await view.onClose();
        versions.dispose();
    });

    it('keeps natural-language image creation available to Agent without submitting before its tool choice', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'natural-image-conversation' });
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        const submit = jest.fn(async () => ({ taskId: 'task_2' }));
        Object.assign(plugin, { imageGenerationService: { list: async () => [], subscribe: () => () => undefined, submit },
            confirmImageGenerationFirstUse: jest.fn(async () => true) });
        await view.onOpen();

        view.prefillComposer('画一张蓝色猫');
        getElementByClass(containerEl, 'send-button-visible').click();
        for (let i = 0; i < 5; i++) await flushPromises();

        expect(submit).not.toHaveBeenCalled();
        expect(streamCalls[0].options.createImage).toBeDefined();
        await streamCalls[0].options.createImage!.submit({ prompt: '蓝色猫', operation: 'generate', count: 1,
            referenceImageRefs: [] });
        expect(submit).toHaveBeenCalledTimes(1);
        expect(await store.getConversation('natural-image-conversation')).not.toBeNull();
        streamCalls[0].resolve();
        await flushPromises();
    });

    it('prepares a complete removable Pagelet attachment without sending and consumes it after one successful Ask', async () => {
        const manager = new ChatHistoryManager({ store: new MemoryChatHistoryStore(), generateId: () => 'pagelet-saved-chat' });
        const { view, containerEl } = createView({ operationsEnabled: true, chatHistoryManager: manager });
        await view.onOpen();
        const context = createPageletHandoffContext();

        await expect(view.preparePageletHandoff(context)).resolves.toEqual({ status: 'prepared' });
        expect(mockResetChatContext).toHaveBeenCalledTimes(1);

        const attachment = getElementByClass(containerEl, 'pa-chat-pagelet-attachment');
        expect(attachment.hidden).toBe(false);
        expect(allText(attachment)).toContain('Verified insight');
        expect(getElementByClass(attachment, 'pa-chat-pagelet-attachment__full').open).toBe(false);
        expect(getElementByClass(attachment, 'pa-chat-pagelet-attachment__sources').open).toBe(false);
        expect(allText(attachment)).toContain(context.body);
        expect(allText(attachment)).toContain('View sources (4)');
        expect(allText(attachment)).toContain('Source A — research/a.md');
        expect(allText(attachment)).toContain('Source B — research/b.md');
        expect(allText(attachment)).toContain('https://example.com/a');
        expect(allText(attachment)).toContain('https://example.com/b');
        expect(getTextArea(containerEl).value).toBe('Discuss this Pagelet insight and help me decide the next step.');
        expect(allText(containerEl)).not.toContain('Summarize current note');
        expect(streamCalls).toHaveLength(0);

        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        expect(streamCalls).toHaveLength(1);
        expect(streamCalls[0].options.pageletHandoff).toEqual(context);
        expect(streamCalls[0].prompt).toBe('Discuss this Pagelet insight and help me decide the next step.');
        const lineage = completeInputLineage([{ kind: 'vault', path: context.anchor.path, via: 'pagelet' }]);
        const savedAttachment = { schemaVersion: 1 as const, conversationId: 'pagelet-saved-chat',
            userMessageId: streamCalls[0].options.runSourceSelection!.userMessageId, originRunId: 'accepted-pagelet-run',
            inputLineage: lineage, handoff: { ...context, bodyHash: 'a'.repeat(64),
                inputEvidence: { lineage, sourceRecords: [], sourceSnapshots: [context.anchor], vaultObservations: [] } } };
        streamCalls[0].options.onTurnMetadata?.({ hasMemoryContent: false, allowedMemorySourcePaths: [],
            acceptedPageletHandoffId: context.id, acceptedPageletAttachment: savedAttachment });
        streamCalls[0].onChunk('A source-backed answer.');
        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();

        expect(attachment.hidden).toBe(true);
        expect(allText(getElementByClass(containerEl, 'pa-chat-pagelet-saved'))).toContain(context.body);
        expect(allText(getElementByClass(containerEl, 'pa-chat-pagelet-saved'))).toContain('From Pagelet: Verified insight');
        const restored = createView({ chatHistoryManager: manager });
        await restored.view.onOpen();
        for (let i = 0; i < 5; i++) await flushPromises();
        expect(allText(getElementByClass(restored.containerEl, 'pa-chat-pagelet-saved'))).toContain(context.body);
        expect(allText(getElementByClass(restored.containerEl, 'pa-chat-pagelet-saved'))).toContain('From Pagelet: Verified insight');
        await restored.view.onClose();
        getTextArea(containerEl).value = 'A follow-up question';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        expect(streamCalls[1].options.pageletHandoff).toBeUndefined();
        expect((streamCalls[1].chatHistory as ChatMessage[]).find(message => message.pageletAttachment)?.pageletAttachment).toEqual(savedAttachment);
        streamCalls[1].resolve();
        await flushPromises();
    });

    it.each([
        {
            caseName: 'AI ready',
            createOptions: {},
            expected: 'Summarize current note',
        },
        {
            caseName: 'AI config missing',
            createOptions: { setupIssue: 'token_missing', inlineSetup: true },
            expected: 'Add your API token to get started.',
        },
    ] as const)('restores the applicable empty state after Remove Pagelet context (%s)', async ({
        caseName: _caseName,
        createOptions,
        expected,
    }) => {
        const { view, containerEl } = createView(createOptions);
        await view.onOpen();
        expect(allText(containerEl)).toContain(expected);
        await expect(view.preparePageletHandoff(createPageletHandoffContext())).resolves.toEqual({
            status: 'prepared',
        });

        if (expected === 'Summarize current note') {
            expect(allText(containerEl)).not.toContain(expected);
        } else {
            expect(allText(containerEl)).toContain(expected);
            expect(allText(containerEl)).not.toContain('Summarize current note');
        }
        getTextArea(containerEl).value = 'Keep my in-progress question';

        getButtonByClass(containerEl, 'pa-chat-pagelet-attachment__remove').click();
        await flushPromises();

        expect(getElementByClass(containerEl, 'pa-chat-pagelet-attachment').hidden).toBe(true);
        expect(allText(containerEl)).toContain(expected);
        expect(getTextArea(containerEl).value).toBe('Keep my in-progress question');
        expect(streamCalls).toEqual([]);
    });

    it('opens deduplicated Pagelet sources through exact current files without disturbing Chat', async () => {
        const { view, containerEl, app, markdownLeaf } = createView();
        const sourceAFile = new TFile();
        const sourceBFile = new TFile();
        Object.assign(sourceAFile, { path: 'research/a.md' });
        Object.assign(sourceBFile, { path: 'research/b.md' });
        const tabLeaf = { openFile: jest.fn(async (_file: TFile) => undefined) };
        const revealOrder: string[] = [];
        const workspace = Object.assign(app.workspace, {
            getLeaf: jest.fn((_kind: 'tab') => tabLeaf),
            getLeavesOfType: jest.fn((_type: 'markdown') => [markdownLeaf]),
            revealLeaf: jest.fn(async (_leaf: unknown) => {
                revealOrder.push('reveal');
            }),
            setActiveLeaf: jest.fn((_leaf: unknown, _params: { focus: boolean }) => {
                revealOrder.push('focus');
            }),
        });
        Object.assign(app.vault, {
            getAbstractFileByPath: jest.fn((path: string) => {
            if (path === 'research/a.md') return sourceAFile;
            if (path === 'research/b.md') return sourceBFile;
            return null;
            }),
        });
        markdownLeaf.view.file = sourceAFile;
        await view.onOpen();

        const context: PageletChatHandoffContext = {
            ...createPageletHandoffContext(),
            sources: [
                { path: 'research/a.md', mtime: 11, size: 101, contentHash: 'a-hash' },
                { path: 'research/a.md', mtime: 11, size: 101, contentHash: 'a-hash' },
                { path: 'research/b.md', mtime: 12, size: 102, contentHash: 'b-hash' },
            ],
            sourceRefs: [
                { path: 'research/a.md', title: 'Source A' },
                { path: 'research/a.md', title: 'Source A duplicate' },
                { path: 'research/b.md', title: 'Source B' },
            ],
            webUrls: [
                'https://example.com/page#one',
                'https://example.com/page#one',
                'https://example.com/page#two',
                'https://example.com/other',
            ],
        };
        await expect(view.preparePageletHandoff(context)).resolves.toEqual({ status: 'prepared' });

        const attachment = getElementByClass(containerEl, 'pa-chat-pagelet-attachment');
        expect(allText(attachment)).toContain('View sources (5)');
        expect(getElementsByClass(attachment, 'pa-chat-pagelet-attachment__source-note')).toHaveLength(2);
        const webLinks = getElementsByClass(attachment, 'pa-chat-pagelet-attachment__source-web');
        expect(webLinks.map(link => link.getAttribute('href'))).toEqual([
            'https://example.com/page#one',
            'https://example.com/page#two',
            'https://example.com/other',
        ]);
        getTextArea(containerEl).value = 'Do not replace this draft';

        getButtonByClass(attachment, 'pa-chat-pagelet-attachment__anchor-note').click();
        await flushPromises();
        expect(allText(getElementByClass(attachment, 'pa-chat-pagelet-attachment__source-status')))
            .toContain("This note can't be opened right now");
        expect(workspace.getLeaf).not.toHaveBeenCalled();
        expect(app.workspace.openLinkText).not.toHaveBeenCalled();

        getElementsByClass(attachment, 'pa-chat-pagelet-attachment__source-note')[0]!.click();
        await flushPromises();
        expect(revealOrder).toEqual(['reveal', 'focus']);
        expect(workspace.setActiveLeaf).toHaveBeenCalledWith(markdownLeaf, { focus: true });
        expect(tabLeaf.openFile).not.toHaveBeenCalled();

        getElementsByClass(attachment, 'pa-chat-pagelet-attachment__source-note')[1]!.click();
        await flushPromises();
        expect(workspace.getLeaf).toHaveBeenCalledWith('tab');
        expect(tabLeaf.openFile).toHaveBeenCalledWith(sourceBFile);
        expect(getTextArea(containerEl).value).toBe('Do not replace this draft');
        expect(streamCalls).toEqual([]);
    });

    it('falls back to the retained Pagelet body when live reading reveal fails', async () => {
        const { view, containerEl, plugin } = createView();
        const hasLivePageletReading = jest.fn((_target: PageletReadingTarget) => true);
        const revealPageletReading = jest.fn(async (_target: PageletReadingTarget) => false);
        Object.assign(plugin, { hasLivePageletReading, revealPageletReading });
        await view.onOpen();
        const bodyHash = 'b'.repeat(64);
        const context: PageletChatHandoffContext = {
            ...createPageletHandoffContext(),
            bodyHash,
        };
        await expect(view.preparePageletHandoff(context)).resolves.toEqual({ status: 'prepared' });

        const attachment = getElementByClass(containerEl, 'pa-chat-pagelet-attachment');
        const full = getElementByClass(attachment, 'pa-chat-pagelet-attachment__full');
        expect(full.open).toBe(false);
        getTextArea(containerEl).value = 'Keep this draft while returning';
        getButtonByClass(attachment, 'pa-chat-pagelet-attachment__reveal').click();
        await flushPromises();

        expect(hasLivePageletReading).toHaveBeenCalledWith({
            anchorPath: context.anchor.path,
            candidateId: context.id,
            bodyHash,
        });
        expect(revealPageletReading).toHaveBeenCalledWith({
            anchorPath: context.anchor.path,
            candidateId: context.id,
            bodyHash,
        });
        expect(full.open).toBe(true);
        expect(allText(attachment)).toContain('The original finding is no longer available.');
        expect(getTextArea(containerEl).value).toBe('Keep this draft while returning');
        expect(streamCalls).toEqual([]);
    });

    it('refuses stale Pagelet preparation without changing the current conversation or draft', async () => {
        const chatHistoryManager = createWritableChatHistoryManager();
        const { view, containerEl } = createView({ chatHistoryManager });
        await view.onOpen();
        const textArea = getTextArea(containerEl);
        expect(textArea.value).toBe('');

        textArea.value = 'Existing prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].onChunk('Existing answer.');
        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();

        const existingHistory = [...view.chatHistory];
        const persistence = (view as unknown as { conversationPersistence: ConversationPersistence }).conversationPersistence;
        const activeConversationId = persistence.activeConversationId;
        const streamCallCount = streamCalls.length;
        const recordTurnCount = chatHistoryManager.recordTurn.mock.calls.length;
        expect(existingHistory.length).toBeGreaterThan(0);
        expect(activeConversationId).not.toBeNull();
        expect(textArea.value).toBe('');
        chatHistoryManager.setActiveConversationId.mockClear();
        mockCancelPendingOperations.mockClear();
        mockResetChatContext.mockClear();

        let releaseValidation: (() => void) | undefined;
        let markValidationStarted: (() => void) | undefined;
        const validationStarted = new Promise<void>(resolve => {
            markValidationStarted = resolve;
        });
        mockValidatePageletHandoff.mockImplementationOnce(async () => {
            markValidationStarted?.();
            await new Promise<void>(resolve => {
                releaseValidation = resolve;
            });
            return false;
        });
        const preparing = view.preparePageletHandoff(createPageletHandoffContext());
        await validationStarted;

        textArea.value = 'Keep this exact draft while validation is pending';
        textArea.dispatchEvent('input');
        releaseValidation?.();

        await expect(preparing).resolves.toEqual({ status: 'invalid' });
        expect(view.chatHistory).toEqual(existingHistory);
        expect(persistence.activeConversationId).toBe(activeConversationId);
        expect(textArea.value).toBe('Keep this exact draft while validation is pending');
        expect(streamCalls).toHaveLength(streamCallCount);
        expect(chatHistoryManager.recordTurn).toHaveBeenCalledTimes(recordTurnCount);
        expect(chatHistoryManager.setActiveConversationId).not.toHaveBeenCalled();
        expect(mockCancelPendingOperations).not.toHaveBeenCalled();
        expect(mockResetChatContext).not.toHaveBeenCalled();
        expect(getElementByClass(containerEl, 'pa-chat-pagelet-attachment').hidden).toBe(true);
    });

    it.each([undefined, 'another-pagelet'])('retains an attachment after completion without its actual-use receipt (%s)', async receipt => {
        const { view, containerEl } = createView();
        await view.onOpen();
        await view.preparePageletHandoff(createPageletHandoffContext());
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        if (receipt) streamCalls[0].options.onTurnMetadata?.({ hasMemoryContent: false,
            allowedMemorySourcePaths: [], acceptedPageletHandoffId: receipt });
        streamCalls[0].onChunk('Completed response.');
        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();
        expect(getElementByClass(containerEl, 'pa-chat-pagelet-attachment').hidden).toBe(false);
    });

    it('fails closed for a draft or active stream and retains Pagelet evidence after provider failure', async () => {
        const chatHistoryManager = createWritableChatHistoryManager();
        const { view, containerEl } = createView({
            chatHistoryManager,
        });
        await view.onOpen();
        const context = createPageletHandoffContext();
        const textArea = getTextArea(containerEl);

        textArea.value = 'Do not replace this draft';
        await expect(view.preparePageletHandoff(context)).resolves.toEqual({ status: 'draft-conflict' });
        expect(textArea.value).toBe('Do not replace this draft');
        expect(getElementByClass(containerEl, 'pa-chat-pagelet-attachment').hidden).toBe(true);

        textArea.value = 'Normal question';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        await expect(view.preparePageletHandoff(context)).resolves.toEqual({ status: 'busy' });
        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();
        expect(chatHistoryManager.recordTurn).toHaveBeenCalledTimes(2);

        textArea.value = '';
        await expect(view.preparePageletHandoff(context)).resolves.toEqual({ status: 'prepared' });
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[1].reject(new Error('provider unavailable'));
        await flushPromises();
        await flushPromises();

        const attachment = getElementByClass(containerEl, 'pa-chat-pagelet-attachment');
        expect(attachment.hidden).toBe(false);
        expect(allText(attachment)).toContain(context.body);
    });

    it('keeps an empty Writing action from being replaced by Pagelet handoff or external prefill', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();
        const draft = (view as unknown as { composerDraft: ComposerDraft<MessageImage> }).composerDraft;
        draft.setWritingIntent();

        expect(view.prefillComposer('An unrelated ordinary question')).toBe(false);
        await expect(view.preparePageletHandoff(createPageletHandoffContext()))
            .resolves.toEqual({ status: 'draft-conflict' });
        expect(getTextArea(containerEl).value).toBe('');
        expect(draft.snapshot('').writingIntent).toBe(true);

        draft.clearWritingIntent();
        await expect(view.preparePageletHandoff(createPageletHandoffContext()))
            .resolves.toEqual({ status: 'prepared' });
        await view.onClose();
    });

    it('clears a prepared Pagelet attachment when the user starts New Chat', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();
        await expect(view.preparePageletHandoff(createPageletHandoffContext())).resolves.toEqual({ status: 'prepared' });

        void getButtonByText(containerEl, 'New Chat').click();
        await flushPromises();
        await flushPromises();

        expect(getElementByClass(containerEl, 'pa-chat-pagelet-attachment').hidden).toBe(true);
        expect(getTextArea(containerEl).value).toBe('');
        expect(allText(containerEl)).toContain('Summarize current note');
    });

    it('keeps the current conversation intact when chat history is unavailable', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();
        const textArea = getTextArea(containerEl);
        textArea.value = 'Keep this conversation';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].onChunk('This answer is only visible locally.');
        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();
        const existingHistory = [...view.chatHistory];
        mockCancelPendingOperations.mockClear();

        await expect(view.preparePageletHandoff(createPageletHandoffContext())).resolves.toEqual({
            status: 'unavailable',
        });

        expect(view.chatHistory).toEqual(existingHistory);
        expect(allText(containerEl)).toContain('Keep this conversation');
        expect(allText(containerEl)).toContain('This answer is only visible locally.');
        expect(textArea.value).toBe('');
        expect(getElementByClass(containerEl, 'pa-chat-pagelet-attachment').hidden).toBe(true);
        expect(mockCancelPendingOperations).not.toHaveBeenCalled();
        expect(mockResetChatContext).not.toHaveBeenCalled();
    });

    it('keeps the current conversation intact when recording its visible turn failed', async () => {
        const chatHistoryManager = createWritableChatHistoryManager({
            recordTurnError: new Error('record failed'),
        });
        const { view, containerEl } = createView({ chatHistoryManager });
        await view.onOpen();
        const textArea = getTextArea(containerEl);
        textArea.value = 'Keep the failed record';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].onChunk('Still visible after the record failure.');
        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();
        expect(chatHistoryManager.recordTurn).toHaveBeenCalledTimes(2);
        const existingHistory = [...view.chatHistory];
        mockCancelPendingOperations.mockClear();

        await expect(view.preparePageletHandoff(createPageletHandoffContext())).resolves.toEqual({
            status: 'unavailable',
        });

        expect(view.chatHistory).toEqual(existingHistory);
        expect(allText(containerEl)).toContain('Keep the failed record');
        expect(allText(containerEl)).toContain('Still visible after the record failure.');
        expect(chatHistoryManager.setActiveConversationId).not.toHaveBeenCalled();
        expect(mockCancelPendingOperations).not.toHaveBeenCalled();
    });

    it('does not clear the UI or pending Operations when the active pointer cannot be cleared', async () => {
        const chatHistoryManager = createWritableChatHistoryManager({
            clearPointerError: new Error('pointer failed'),
        });
        const { view, containerEl } = createView({ chatHistoryManager });
        await view.onOpen();
        const textArea = getTextArea(containerEl);
        textArea.value = 'Persisted current conversation';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].onChunk('Persisted current answer.');
        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();
        expect(chatHistoryManager.recordTurn).toHaveBeenCalledTimes(2);
        const existingHistory = [...view.chatHistory];
        mockCancelPendingOperations.mockClear();

        await expect(view.preparePageletHandoff(createPageletHandoffContext())).resolves.toEqual({
            status: 'unavailable',
        });

        expect(chatHistoryManager.setActiveConversationId).toHaveBeenCalledWith(null);
        expect(view.chatHistory).toEqual(existingHistory);
        expect(allText(containerEl)).toContain('Persisted current conversation');
        expect(allText(containerEl)).toContain('Persisted current answer.');
        expect(textArea.value).toBe('');
        expect(getElementByClass(containerEl, 'pa-chat-pagelet-attachment').hidden).toBe(true);
        expect(mockCancelPendingOperations).not.toHaveBeenCalled();
    });

    async function createConversationWithDeferredHandoffClear(input: { prompt: string; answer: string }) {
        let releaseClear: (() => void) | undefined;
        let markClearStarted: (() => void) | undefined;
        let clearReleased = false;
        const clearGate = new Promise<void>((resolve) => {
            releaseClear = resolve;
        });
        const clearStarted = new Promise<void>((resolve) => {
            markClearStarted = resolve;
        });
        const chatHistoryManager = createWritableChatHistoryManager();
        chatHistoryManager.setActiveConversationId.mockImplementation(async (id: string | null) => {
            if (id !== null) return;
            markClearStarted?.();
            await clearGate;
        });
        const { view, containerEl } = createView({ chatHistoryManager });
        await view.onOpen();
        const textArea = getTextArea(containerEl);
        textArea.value = input.prompt;
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].onChunk(input.answer);
        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();
        const release = () => {
            if (clearReleased) return;
            clearReleased = true;
            releaseClear?.();
        };
        const cleanup = async () => {
            release();
            for (const call of streamCalls) call.resolve();
            await flushPromises();
            await flushPromises();
        };
        return {
            view,
            containerEl,
            textArea,
            chatHistoryManager,
            clearStarted,
            releaseClear: release,
            cleanup,
        };
    }

    it('restores the prior pointer and leaves Chat intact when the user starts a stream during a deferred handoff', async () => {
        const deferred = await createConversationWithDeferredHandoffClear({
            prompt: 'Existing prompt',
            answer: 'Existing answer.',
        });
        const { view, containerEl, textArea, chatHistoryManager, clearStarted, releaseClear } = deferred;
        try {
            const existingHistory = [...view.chatHistory];
            mockCancelPendingOperations.mockClear();

            const preparing = view.preparePageletHandoff(createPageletHandoffContext());
            await clearStarted;
            textArea.value = 'User took over while Pagelet was opening';
            void getButtonByText(containerEl, 'Ask').click();
            await flushPromises();
            expect(streamCalls).toHaveLength(2);
            releaseClear();

            await expect(preparing).resolves.toEqual({ status: 'busy' });
            expect(chatHistoryManager.setActiveConversationId.mock.calls).toEqual([
                [null],
                ['conv_pagelet_handoff'],
            ]);
            expect(view.chatHistory).toEqual(existingHistory);
            expect(getElementByClass(containerEl, 'pa-chat-pagelet-attachment').hidden).toBe(true);
            expect(allText(containerEl)).toContain('User took over while Pagelet was opening');
            expect(mockCancelPendingOperations).not.toHaveBeenCalled();

            streamCalls[1].resolve();
            await flushPromises();
            await flushPromises();
        } finally {
            await deferred.cleanup();
        }
    });

    it('cancels a deferred handoff without resetting Chat when its Panel signal aborts', async () => {
        const deferred = await createConversationWithDeferredHandoffClear({
            prompt: 'Conversation before Panel close',
            answer: 'Answer before Panel close.',
        });
        const { view, containerEl, textArea, chatHistoryManager, clearStarted, releaseClear } = deferred;
        try {
            const existingHistory = [...view.chatHistory];
            mockCancelPendingOperations.mockClear();
            const controller = new AbortController();

            const preparing = view.preparePageletHandoff(
                createPageletHandoffContext(),
                controller.signal,
            );
            await clearStarted;
            controller.abort();
            releaseClear();

            await expect(preparing).resolves.toEqual({ status: 'unavailable' });
            expect(chatHistoryManager.setActiveConversationId.mock.calls).toEqual([
                [null],
                ['conv_pagelet_handoff'],
            ]);
            expect(view.chatHistory).toEqual(existingHistory);
            expect(textArea.value).toBe('');
            expect(getElementByClass(containerEl, 'pa-chat-pagelet-attachment').hidden).toBe(true);
            expect(mockCancelPendingOperations).not.toHaveBeenCalled();
        } finally {
            await deferred.cleanup();
        }
    });

    it('serializes concurrent Pagelet handoff preparation requests', async () => {
        const deferred = await createConversationWithDeferredHandoffClear({
            prompt: 'Persist me first',
            answer: 'Persisted answer.',
        });
        const { view, containerEl, chatHistoryManager, clearStarted, releaseClear } = deferred;
        try {
            const firstContext = createPageletHandoffContext();
            const secondContext = { ...firstContext, id: 'pagelet-cache-2' };
            const first = view.preparePageletHandoff(firstContext);
            await clearStarted;
            const second = view.preparePageletHandoff(secondContext);
            await flushPromises();
            expect(chatHistoryManager.setActiveConversationId).toHaveBeenCalledTimes(1);
            releaseClear();

            await expect(first).resolves.toEqual({ status: 'prepared' });
            await expect(second).resolves.toEqual({ status: 'draft-conflict' });
            expect(chatHistoryManager.setActiveConversationId).toHaveBeenCalledTimes(1);
            expect(allText(getElementByClass(containerEl, 'pa-chat-pagelet-attachment'))).toContain(firstContext.body);
        } finally {
            await deferred.cleanup();
        }
    });

    it('explains a typed early context overflow before any lifecycle event exists', async () => {
        const chatHistoryManager = createWritableChatHistoryManager();
        const { view, containerEl } = createView({ chatHistoryManager });
        await view.onOpen();
        getTextArea(containerEl).value = 'oversized current input';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].reject(new PaAgentContextOverflowError(120_001, 120_000));
        await flushPromises();
        await flushPromises();

        expect(allText(containerEl)).toContain('The current context is too long to continue.');
        expect(allText(containerEl)).not.toContain('PaAgentContextOverflowError');
        expect(allText(containerEl)).not.toContain('exceeds the local context budget');
        expect(view.chatHistory).toHaveLength(0);
        expect(streamCalls).toHaveLength(1);
        expect(chatHistoryManager.startConversation).toHaveBeenCalledTimes(1);
        expect(chatHistoryManager.recordTurn).toHaveBeenCalledTimes(2);
    });

    it.each([
        ['completed', true],
        ['completed_with_warning', false],
        ['incomplete', false],
    ] as const)('consumes Pagelet evidence only for canonical %s', async (status, shouldConsume) => {
        const { view, containerEl } = createView();
        await view.onOpen();
        await expect(view.preparePageletHandoff(createPageletHandoffContext())).resolves.toEqual({
            status: 'prepared',
        });

        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].onChunk('Canonical response.');
        emitCanonical(streamCalls[0], canonicalEvent({ type: 'agent_start' }));
        streamCalls[0].options.onTurnMetadata?.({ hasMemoryContent: false, allowedMemorySourcePaths: [],
            acceptedPageletHandoffId: streamCalls[0].options.pageletHandoff?.id });
        emitCanonical(streamCalls[0], canonicalEvent({ type: 'agent_end', status }));
        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();

        expect(getElementByClass(containerEl, 'pa-chat-pagelet-attachment').hidden).toBe(shouldConsume);
    });

    it('retains Pagelet evidence after a legacy partial-output failure', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();
        await expect(view.preparePageletHandoff(createPageletHandoffContext())).resolves.toEqual({
            status: 'prepared',
        });

        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].onChunk('Partial response.');
        streamCalls[0].options.onEvent?.({
            version: 1,
            turnId: 'legacy_turn_1',
            seq: 1,
            timestamp: 100,
            kind: 'partial-output-error',
            category: 'provider',
        });
        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();

        expect(getElementByClass(containerEl, 'pa-chat-pagelet-attachment').hidden).toBe(false);
        expect(view.chatHistory[1].shareCardEligible).toBe(false);
        expect(getButtonsByClass(containerEl, 'share-card-message-button')).toHaveLength(0);
    });

    it('shows direct Operations results and allows Undo before the model turn finishes', async () => {
        const { view, containerEl, plugin } = createView({ operationsEnabled: true });
        await view.onOpen();
        const operation: PreparedOperation = {
            id: 'operation_1',
            toolCallId: 'call_1',
            name: 'vault_create',
            input: {
                path: '0.unsorted/decision.md',
                content: '# Decision\n\nKeep the quiet default.',
            },
            path: '0.unsorted/decision.md',
            expectedBefore: null,
            expectedAfter: '# Decision\n\nKeep the quiet default.',
        };
        const intent: OperationsIntent = {
            id: 'intent_1',
            runId: 'run_1',
            turnId: 'turn_1',
            createdAt: Date.now(),
            expiresAt: Date.now() + 60_000,
            operations: [operation],
            state: 'pending',
        };
        const execution: OperationsExecutionResult = {
            intentId: intent.id,
            state: 'completed',
            operations: [{
                operationId: operation.id,
                toolCallId: operation.toolCallId,
                name: operation.name,
                path: operation.path,
                status: 'succeeded',
                receiptId: 'receipt_1',
            }],
        };
        mockUndoOperations.mockResolvedValue([{
            receiptId: 'receipt_1',
            operationId: operation.id,
            path: operation.path,
            status: 'undone',
        }]);

        getTextArea(containerEl).value = 'Save this decision';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        const call = streamCalls[0];
        emitCanonical(call, canonicalEvent({ type: 'agent_start', scope: 'run', turnId: '__run__', runId: intent.runId }));
        call.options.onOperationsIntentStaged?.(intent);

        const card = getElementByClass(containerEl, 'pa-operations-intent-card');
        expect(walkAll(card, el => el.tagName === 'button' && allText(el) === 'Confirm changes')).toHaveLength(0);
        const openReviewButton = getButtonByText(card, 'Open full review');
        openReviewButton.click();
        expect(plugin.registerOperationsReviewSession).toHaveBeenCalledTimes(1);
        const registerReviewSession = plugin.registerOperationsReviewSession as jest.MockedFunction<
            (session: { reviewId: string }) => void
        >;
        const registeredSession = registerReviewSession.mock.calls[0]?.[0];
        expect(plugin.openOperationsReview).toHaveBeenCalledWith(
            registeredSession.reviewId,
        );

        emitOperationsExecution(execution);
        await flushPromises();
        expect(allText(card)).toContain('Updated 1 notes');

        call.resolve();
        await waitForTurnCompletion(view);
        getButtonByText(card, 'View all changes').click();
        await flushPromises();
        expect(allText(card)).toContain('0.unsorted/decision.md');
        expect(allText(card)).toContain('Keep the quiet default.');

        const undoButton = getButtonByText(card, 'Undo');
        expect(undoButton.hidden).toBe(false);
        expect(undoButton.disabled).toBe(false);
        mockUndoOperationsRequest.mockResolvedValueOnce([{
            receiptId: 'receipt_1',
            operationId: operation.id,
            path: operation.path,
            status: 'undone',
        }]);
        await undoButton.click();
        await flushPromises();
        expect(mockUndoOperationsRequest).toHaveBeenCalledWith(expect.objectContaining({
            runId: 'run_1', intentIds: ['intent_1'],
        }));
        expect(allText(card)).toContain("This request's changes were undone");
        expect(allText(card)).toContain('Historical changes');
    });

    it.each(['checkpoint', 'expired', 'failed'] as const)('shows compound image effects and retains them through %s Undo feedback inline', async undoScenario => {
        const { view, containerEl } = createView({ operationsEnabled: true });
        await view.onOpen();
        const operation: PreparedOperation = {
            kind: 'note_image_removal',
            id: 'operation_image_inline',
            toolCallId: 'call_image_inline',
            name: 'remove_note_image',
            input: {
                notePath: 'notes/image-inline.md',
                imageReference: '![[assets/image-inline.png]]',
                attachmentAction: 'delete',
            },
            path: 'notes/image-inline.md',
            expectedBefore: 'Before ![[assets/image-inline.png]] after',
            expectedAfter: 'Before  after',
            effects: {
                note: { path: 'notes/image-inline.md', status: 'not_started' },
                attachment: {
                    path: 'assets/image-inline.png',
                    action: 'delete',
                    plannedAction: 'remove',
                    status: 'not_started',
                },
            },
            coverage: { kind: 'scoped_vault_search', complete: true },
            undoLimitation: 'temporary-attachment-and-note',
        };
        const intent: OperationsIntent = {
            id: 'intent_image_inline',
            runId: 'run_image_inline',
            turnId: 'turn_image_inline',
            createdAt: Date.now(),
            expiresAt: Date.now() + 60_000,
            operations: [operation],
            state: 'pending',
        };
        const execution: OperationsExecutionResult = {
            intentId: intent.id,
            state: 'partial',
            operations: [{
                operationId: operation.id,
                toolCallId: operation.toolCallId,
                name: operation.name,
                path: operation.path,
                status: 'unknown',
                receiptId: 'receipt_image_inline',
                message: 'Attachment deletion outcome could not be verified.',
                effects: [
                    { key: 'note', status: 'applied' },
                    { key: 'attachment', status: 'unknown' },
                ],
                undoAvailable: true,
            }],
        };
        mockUndoOperationsRequest.mockResolvedValue([{
            receiptId: 'receipt_image_inline',
            operationId: operation.id,
            path: operation.path,
            status: undoScenario === 'checkpoint' ? 'stale' : undoScenario,
            ...(undoScenario === 'checkpoint' ? {
                checkpoint: 'attachment-restored' as const,
                effects: [
                    { key: 'note' as const, status: 'applied' as const },
                    { key: 'attachment' as const, status: 'restored' as const },
                ],
            } : { message: 'Recovery is no longer available.' }),
            undoAvailable: undoScenario === 'checkpoint',
        }]);

        getTextArea(containerEl).value = 'Remove this image and its file';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        emitCanonical(streamCalls[0], canonicalEvent({ type: 'agent_start', scope: 'run', turnId: '__run__', runId: intent.runId }));
        streamCalls[0].options.onOperationsIntentStaged?.(intent);
        const card = getElementByClass(containerEl, 'pa-operations-intent-card');
        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();
        runAnimationFrames(true);
        emitOperationsExecution(execution);
        await flushPromises();
        expect(allText(card)).toContain('Some changes were applied');
        getButtonByText(card, 'View all changes').click();
        await flushPromises();
        expect(allText(card)).toContain('assets/image-inline.png');
        expect(allText(card)).toContain('Note: Applied');
        expect(allText(card)).toContain('Image file: Outcome unknown');
        expect(allText(card)).toContain('Attachment deletion outcome could not be verified.');
        const undoButton = getButtonByText(card, 'Undo');
        expect(undoButton.hidden).toBe(false);
        expect(undoButton.disabled).toBe(false);
        await undoButton.click();
        await flushPromises();

        expect(mockUndoOperationsRequest).toHaveBeenCalledWith(expect.objectContaining({
            runId: 'run_image_inline', intentIds: ['intent_image_inline'],
        }));
        if (undoScenario === 'checkpoint') {
            expect(allText(card)).toContain('The image file was restored; the note still needs recovery');
            expect(allText(card)).toContain('Image file: Undone');
            // Checkpoint is a stale partial restore: the blocking reason and
            // the restored attachment fact must both stay visible.
            expect(allText(card)).toContain('Could not undo safely');
        } else {
            expect(allText(card)).toContain('Note: Applied');
            expect(allText(card)).toContain('Image file: Outcome unknown');
            expect(allText(card)).toContain('Could not undo safely');
        }
    });

    it('shows shared-image conflicts with review and no Confirm or pending Cancel', async () => {
        const { view, containerEl, plugin } = createView({ operationsEnabled: true });
        await view.onOpen();
        const intent: OperationsIntent = {
            id: 'intent_shared_image',
            runId: 'run_shared_image',
            turnId: 'turn_shared_image',
            createdAt: Date.now(),
            expiresAt: Date.now() + 60_000,
            state: 'pending',
            operations: [{
                kind: 'note_image_removal',
                id: 'operation_shared_image',
                toolCallId: 'call_shared_image',
                name: 'remove_note_image',
                input: { notePath: 'notes/image.md', imageReference: '![[assets/image.png]]', attachmentAction: 'delete' },
                path: 'notes/image.md',
                expectedBefore: '![[assets/image.png]]',
                expectedAfter: '',
                effects: {
                    note: { path: 'notes/image.md', status: 'not_started' },
                    attachment: { path: 'assets/image.png', action: 'delete', plannedAction: 'remove', status: 'not_started' },
                },
                coverage: { kind: 'scoped_vault_search', complete: true },
                undoLimitation: 'temporary-attachment-and-note',
                block: {
                    reason: 'shared_reference',
                    conflicts: [{ sourcePath: 'notes/shared.md', syntax: 'wiki-embed', remainsInSelectedNote: false }],
                },
            }],
        };
        getTextArea(containerEl).value = 'Remove the image and attachment';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        emitCanonical(streamCalls[0], canonicalEvent({ type: 'agent_start', scope: 'run', turnId: '__run__', runId: intent.runId }));
        streamCalls[0].options.onOperationsIntentStaged?.(intent);
        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();
        runAnimationFrames(true);

        const card = getElementByClass(containerEl, 'pa-operations-intent-card');
        getButtonByText(card, 'View all changes').click();
        await flushPromises();
        expect(allText(card)).toContain('notes/shared.md');
        expect(allText(card)).toContain('The note and attachment have not been changed.');
        expect(allText(card)).not.toContain('The local image file will be deleted');
        expect(walkAll(card, el => el.tagName === 'button' && allText(el) === 'Confirm changes')).toHaveLength(0);
        expect(walkAll(card, el => el.tagName === 'button' && allText(el) === 'Cancel')).toHaveLength(0);
        getButtonByText(card, 'Open full review').click();
        await flushPromises();
        expect(plugin.openOperationsReview).toHaveBeenCalledTimes(1);
    });

    it('shows a full-review route failure without writing the pending proposal', async () => {
        const { view, containerEl, plugin } = createView({ operationsEnabled: true });
        await view.onOpen();
        const openOperationsReview = plugin.openOperationsReview as jest.MockedFunction<
            (_reviewId: string) => Promise<void>
        >;
        openOperationsReview.mockRejectedValueOnce(new Error('route unavailable'));
        const operation: PreparedOperation = {
            id: 'operation_open_failed',
            toolCallId: 'call_open_failed',
            name: 'vault_append',
            input: { path: 'notes/open-failed.md', content: '\nnot written' },
            path: 'notes/open-failed.md',
            expectedBefore: 'before',
            expectedAfter: 'before\nnot written',
        };
        const intent: OperationsIntent = {
            id: 'intent_open_failed',
            runId: 'run_open_failed',
            turnId: 'turn_open_failed',
            createdAt: Date.now(),
            expiresAt: Date.now() + 60_000,
            operations: [operation],
            state: 'pending',
        };

        getTextArea(containerEl).value = 'Prepare route failure';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        emitCanonical(streamCalls[0], canonicalEvent({ type: 'agent_start', scope: 'run', turnId: '__run__', runId: intent.runId }));
        streamCalls[0].options.onOperationsIntentStaged?.(intent);
        const card = getElementByClass(containerEl, 'pa-operations-intent-card');
        getButtonByText(card, 'Open full review').click();
        await flushPromises();

        expect(plugin.openOperationsReview).toHaveBeenCalledTimes(1);
        expect(allText(card)).toContain('Could not open the full review.');
        expect(allText(card)).not.toContain('route unavailable');
        expect(walkAll(card, el => el.tagName === 'button' && allText(el) === 'Confirm changes')).toHaveLength(0);
        streamCalls[0].resolve();
        await flushPromises();
    });

    it('mounts one batch-wide compact Operations diff and reports hidden notes', async () => {
        mountOperationsDiffMock.mountOperationsDiff.mockClear();
        const { view, containerEl } = createView({ operationsEnabled: true });
        await view.onOpen();
        const beforeLines = Array.from({ length: 7 }, (_value, index) => `before-${index + 1}`);
        const afterLines = Array.from({ length: 7 }, (_value, index) => `after-${index + 1}`);
        const before = beforeLines.join('\n');
        const after = afterLines.join('\n');
        const operations: PreparedOperation[] = ['one', 'two', 'three'].map(name => ({
            id: `operation-bulk-${name}`,
            toolCallId: `call-bulk-${name}`,
            name: 'vault_process' as const,
            input: {
                path: `notes/bulk-${name}.md`,
                operation: 'replace' as const,
                params: { search: before, replace: after },
            },
            path: `notes/bulk-${name}.md`,
            expectedBefore: before,
            expectedAfter: after,
        }));
        const intent: OperationsIntent = {
            id: 'intent-bulk',
            runId: 'run-bulk',
            turnId: 'turn-bulk',
            createdAt: Date.now(),
            expiresAt: Date.now() + 60_000,
            operations,
            state: 'pending',
        };
        const execution: OperationsExecutionResult = {
            intentId: intent.id,
            state: 'completed',
            operations: operations.map((operation, index) => ({
                operationId: operation.id,
                toolCallId: operation.toolCallId,
                name: operation.name,
                path: operation.path,
                status: 'succeeded' as const,
                receiptId: `receipt-bulk-${index}`,
            })),
        };

        getTextArea(containerEl).value = 'Prepare many changes';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        emitCanonical(streamCalls[0], canonicalEvent({ type: 'agent_start', scope: 'run', turnId: '__run__', runId: intent.runId }));
        streamCalls[0].options.onOperationsIntentStaged?.(intent);
        emitOperationsExecution(execution);
        await flushPromises();
        const card = getElementByClass(containerEl, 'pa-operations-intent-card');
        getButtonByText(card, 'View all changes').click();
        await flushPromises();

        expect(mountOperationsDiffMock.mountOperationsDiff).toHaveBeenCalledTimes(1);
        const mountOptions = mountOperationsDiffMock.mountOperationsDiff.mock.calls[0]![1] as {
            model: { groups: Array<{ path: string }> };
            mode: string;
        };
        expect(mountOptions.mode).toBe('request');
        expect(mountOptions.model.groups).toHaveLength(3);
        const details = getElementByClass(card, 'pa-operations-request-card__details');
        expect(allText(details)).toContain('notes/bulk-one.md');
        expect(allText(details)).toContain('notes/bulk-two.md');
        expect(allText(details)).toContain('notes/bulk-three.md');
        expect(allText(details)).not.toContain('not shown');

        streamCalls[0].resolve();
        await flushPromises();
    });

    it('submits one visible save request from a qualifying vault-backed conclusion', async () => {
        const { view, containerEl } = createView({ operationsEnabled: true });
        await view.onOpen();

        getTextArea(containerEl).value = 'Summarize the decision from these notes';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].options.onTurnMetadata?.({
            hasMemoryContent: false,
            allowedMemorySourcePaths: [],
            contextUsed: [{
                category: 'current-note',
                label: 'Current note',
                sources: [{ path: 'notes/decision.md' }],
            }],
        });
        streamCalls[0].onChunk('# Decision\n\n' + 'A source-backed conclusion with a clear next step. '.repeat(12));
        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();

        const suggestion = getElementByClass(containerEl, 'pa-operations-save-suggestion');
        expect(allText(suggestion)).toContain('worth keeping');
        jest.useFakeTimers();
        getButtonByText(suggestion, 'Save').click();
        jest.runOnlyPendingTimers();
        await Promise.resolve();
        jest.useRealTimers();
        await flushPromises();

        expect(streamCalls).toHaveLength(2);
        expect(streamCalls[1].prompt).toContain('Save the conclusion from your previous answer');
        expect(getElementsByClass(containerEl, 'pa-operations-save-suggestion')).toHaveLength(1);
        streamCalls[1].resolve();
        await flushPromises();
    });

    it('keeps a save suggestion retryable when a draft blocks dispatch', async () => {
        const { view, containerEl } = createView({ operationsEnabled: true });
        await view.onOpen();

        getTextArea(containerEl).value = 'Summarize this plan';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].options.onTurnMetadata?.({
            hasMemoryContent: false,
            allowedMemorySourcePaths: [],
            contextUsed: [{ category: 'current-note', label: 'Current note' }],
        });
        streamCalls[0].onChunk('## Plan\n\n- ' + 'A complete, source-backed plan with a settled decision. '.repeat(12));
        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();

        const textArea = getTextArea(containerEl);
        textArea.value = 'my next question';
        const suggestion = getElementByClass(containerEl, 'pa-operations-save-suggestion');
        const saveButton = getButtonByText(suggestion, 'Save');
        jest.useFakeTimers();
        saveButton.click();
        jest.runOnlyPendingTimers();
        await Promise.resolve();
        jest.useRealTimers();
        await flushPromises();

        expect(textArea.value).toBe('my next question');
        expect(streamCalls).toHaveLength(1);
        expect(saveButton.hidden).toBe(false);
        expect(saveButton.disabled).toBe(false);
        expect(allText(suggestion)).toContain('Send your current draft first');

        textArea.value = '';
        jest.useFakeTimers();
        saveButton.click();
        jest.runOnlyPendingTimers();
        await Promise.resolve();
        jest.useRealTimers();
        await flushPromises();

        expect(streamCalls).toHaveLength(2);
        expect(streamCalls[1].prompt).toContain('Save the conclusion from your previous answer');
        expect(saveButton.hidden).toBe(true);
        streamCalls[1].resolve();
        await flushPromises();
    });

    it.each(['Clear Chat', 'New Chat'] as const)(
        '%s discards pending Operations intents before resetting the conversation',
        async (actionLabel) => {
            const { view, containerEl } = createView({ operationsEnabled: true });
            await view.onOpen();
            mockCancelPendingOperations.mockClear();

            const operation: PreparedOperation = {
                id: `operation_${actionLabel}`,
                toolCallId: `call_${actionLabel}`,
                name: 'vault_append',
                input: { path: 'notes/decision.md', content: '\nKeep this.' },
                path: 'notes/decision.md',
                expectedBefore: '# Decision',
                expectedAfter: '# Decision\nKeep this.',
            };
            const intent: OperationsIntent = {
                id: `intent_${actionLabel}`,
                runId: 'run_reset',
                turnId: 'turn_reset',
                createdAt: Date.now(),
                expiresAt: Date.now() + 60_000,
                operations: [operation],
                state: 'pending',
            };

            getTextArea(containerEl).value = 'Prepare a note update';
            void getButtonByText(containerEl, 'Ask').click();
            await flushPromises();
            emitCanonical(streamCalls[0], canonicalEvent({ type: 'agent_start', scope: 'run', turnId: '__run__', runId: intent.runId }));
        streamCalls[0].options.onOperationsIntentStaged?.(intent);
            streamCalls[0].onChunk('Review this proposed change.');
            streamCalls[0].resolve();
            await flushPromises();
            await flushPromises();

            const card = getElementByClass(containerEl, 'pa-operations-intent-card');
            const openReviewButton = getButtonByText(card, 'Open full review');
            let releasePendingWrites!: () => void;
            const pendingWrites = new Promise<void>((resolve) => {
                releasePendingWrites = resolve;
            });
            const persistence = (view as unknown as {
                conversationPersistence: { waitForPendingWrites: () => Promise<void> };
            }).conversationPersistence;
            const waitForPendingWrites = jest.spyOn(persistence, 'waitForPendingWrites')
                .mockReturnValueOnce(pendingWrites);
            mockCancelPendingOperations.mockClear();
            getButtonByText(containerEl, actionLabel).click();
            await Promise.resolve();

            expect(waitForPendingWrites).toHaveBeenCalledTimes(1);
            expect(mockCancelPendingOperations).toHaveBeenCalledTimes(1);
            expect(openReviewButton.disabled).toBe(true);
            expect(walkAll(card, el => el.tagName === 'button' && allText(el) === 'Confirm changes')).toHaveLength(0);
            expect(getElementsByClass(containerEl, 'pa-operations-intent-card')).toHaveLength(1);

            releasePendingWrites();
            await flushPromises();
            await flushPromises();
            expect(getElementsByClass(containerEl, 'pa-operations-intent-card')).toHaveLength(0);
            expect(mockResetChatContext).toHaveBeenCalledTimes(1);
        },
    );

    it('formats bounded operation-specific previews without HTML injection', () => {
        const operation = {
            id: 'operation_preview',
            toolCallId: 'call_preview',
            name: 'frontmatter_update',
            input: {
                path: 'notes/project.md',
                set: { status: '<script>alert(1)</script>' },
                delete: ['legacy'],
            },
            path: 'notes/project.md',
            expectedBefore: '---\nlegacy: true\n---\nBody',
            expectedAfter: '---\nstatus: value\n---\nBody',
        } satisfies PreparedOperation;

        expect(formatOperationsPreview(operation)).toBe([
            'Set status: "<script>alert(1)</script>"',
            'Remove legacy',
        ].join('\n'));
    });

    it('cleans an Operations card once on source reset and not again when the whole view closes', async () => {
        mockUnmountOperationsDiff.mockClear();
        mountOperationsDiffMock.mountOperationsDiff.mockClear();
        const { view, containerEl } = createView({ operationsEnabled: true });
        await view.onOpen();
        const operation: PreparedOperation = {
            id: 'operation_cleanup',
            toolCallId: 'call_cleanup',
            name: 'vault_append',
            input: { path: 'notes/cleanup.md', content: '\ncleanup' },
            path: 'notes/cleanup.md',
            expectedBefore: 'before',
            expectedAfter: 'before\ncleanup',
        };
        const intent: OperationsIntent = {
            id: 'intent_cleanup',
            runId: 'run_cleanup',
            turnId: 'turn_cleanup',
            createdAt: Date.now(),
            expiresAt: Date.now() + 60_000,
            operations: [operation],
            state: 'pending',
        };

        getTextArea(containerEl).value = 'Prepare cleanup';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        emitCanonical(streamCalls[0], canonicalEvent({ type: 'agent_start', scope: 'run', turnId: '__run__', runId: intent.runId }));
        streamCalls[0].options.onOperationsIntentStaged?.(intent);
        streamCalls[0].onChunk('Review this proposal.');
        emitOperationsExecution({
            intentId: intent.id,
            state: 'completed',
            operations: [{
                operationId: operation.id,
                toolCallId: operation.toolCallId,
                name: operation.name,
                path: operation.path,
                status: 'succeeded',
                receiptId: 'receipt_cleanup',
            }],
        });
        await flushPromises();
        const card = getElementByClass(containerEl, 'pa-operations-intent-card');
        getButtonByText(card, 'View all changes').click();
        await flushPromises();
        expect(mountOperationsDiffMock.mountOperationsDiff).toHaveBeenCalledTimes(1);
        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();

        const teardown = (view as unknown as {
            viewTeardownCallbacks: Set<() => void>;
        }).viewTeardownCallbacks;
        const teardownCountAfterCard = teardown.size;

        getButtonByText(containerEl, 'Clear Chat').click();
        await flushPromises();
        await flushPromises();

        expect(mockUnmountOperationsDiff).toHaveBeenCalledTimes(1);
        expect(teardown.size).toBeLessThanOrEqual(teardownCountAfterCard);
        expect(getElementsByClass(containerEl, 'pa-operations-intent-card')).toHaveLength(0);

        await view.onClose();
        expect(mockUnmountOperationsDiff).toHaveBeenCalledTimes(1);
        expect(teardown.size).toBe(0);
    });

    afterEach(() => {
        jest.restoreAllMocks();
        jest.useRealTimers();
    });

    it('aborts and ignores stale stream callbacks when the chat is cleared', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'write a long answer';
        const askButton = getButtonByText(containerEl, 'Ask');
        const cancelButton = getButtonByClass(containerEl, 'cancel-button');
        void askButton.click();
        await flushPromises();

        expect(streamCalls).toHaveLength(1);
        expectHidden(askButton, 'send-button-visible', 'send-button-hidden');
        expectVisible(cancelButton, 'cancel-button-visible', 'cancel-button-hidden');
        getButtonByText(containerEl, 'Clear Chat').click();
        await flushPromises();

        const call = streamCalls[0];
        expect(call.signal?.aborted).toBe(true);
        expectVisible(askButton, 'send-button-visible', 'send-button-hidden');
        expect(askButton.disabled).toBe(true);
        expectHidden(cancelButton, 'cancel-button-visible', 'cancel-button-hidden');
        call.options.onStatus?.({ type: 'thinking' } as ChatAgentStatus);
        call.options.onReasoningChunk?.('late thinking');
        call.onChunk('late chunk');
        call.reject(new DOMException('Aborted', 'AbortError'));
        await flushPromises();
        await flushPromises();
        runAnimationFrames(true);

        expect(view.chatHistory).toEqual([]);
        expect(getResponseDiv(view).scrollToCalls).toEqual([]);
        expect(allText(containerEl)).not.toContain('*Generation cancelled*');
        expect(allText(containerEl)).not.toContain('late chunk');
        expect(allText(containerEl)).not.toContain('late thinking');
        expect(allText(containerEl)).not.toContain('Deciding what context to use');
    });

    it('aborts and ignores stale stream callbacks after the view closes', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'write a long answer';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();

        expect(streamCalls).toHaveLength(1);
        await view.onClose();
        expect(mockResetChatContext).toHaveBeenCalledTimes(1);
        expect(mockDisposeChatService).toHaveBeenCalledTimes(1);

        const call = streamCalls[0];
        expect(call.signal?.aborted).toBe(true);
        expect(globalThis.window.cancelAnimationFrame).toHaveBeenCalledWith(1);
        call.options.onStatus?.({ type: 'thinking' } as ChatAgentStatus);
        call.onChunk('late chunk');
        call.reject(new DOMException('Aborted', 'AbortError'));
        await flushPromises();
        await flushPromises();
        runAnimationFrames(true);

        expect(view.chatHistory).toEqual([]);
        expect(getResponseDiv(view).scrollToCalls).toEqual([]);
        expect(allText(containerEl)).not.toContain('*Generation cancelled*');
        expect(allText(containerEl)).not.toContain('late chunk');
        expect(allText(containerEl)).not.toContain('Deciding what context to use');
    });

    it('keeps auto-scroll enabled for layout-only scroll events', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'write while layout changes';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        runAnimationFrames(true);

        const responseDiv = getResponseDiv(view);
        responseDiv.scrollHeight = 1000;
        responseDiv.clientHeight = 300;
        responseDiv.scrollTop = 0;
        responseDiv.dispatchEvent('scroll');
        const scrollCallCountBeforeStatus = responseDiv.scrollToCalls.length;

        streamCalls[0].options.onStatus?.({ type: 'thinking' } as ChatAgentStatus);
        runAnimationFrames();

        expect(responseDiv.scrollToCalls.slice(scrollCallCountBeforeStatus)).toContainEqual({
            top: 700,
            behavior: 'smooth',
        });
    });

    it('pauses auto-scroll after explicit touch scrolling', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'write while user scrolls';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        runAnimationFrames(true);

        const responseDiv = getResponseDiv(view);
        responseDiv.scrollHeight = 1000;
        responseDiv.clientHeight = 300;
        responseDiv.scrollTop = 0;
        responseDiv.dispatchEvent('touchstart');
        responseDiv.dispatchEvent('scroll');
        const scrollCallCountBeforeStatus = responseDiv.scrollToCalls.length;

        streamCalls[0].options.onStatus?.({ type: 'thinking' } as ChatAgentStatus);
        runAnimationFrames();

        expect(responseDiv.scrollToCalls).toHaveLength(scrollCallCountBeforeStatus);
        await view.onClose();
    });

    it('pauses auto-scroll after keyboard scrolling', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'write while keyboard scrolls';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        runAnimationFrames(true);

        const responseDiv = getResponseDiv(view);
        responseDiv.scrollHeight = 1000;
        responseDiv.clientHeight = 300;
        responseDiv.scrollTop = 0;
        responseDiv.dispatchEvent('keydown', { key: 'PageUp' });
        responseDiv.dispatchEvent('scroll');
        const scrollCallCountBeforeStatus = responseDiv.scrollToCalls.length;

        streamCalls[0].options.onStatus?.({ type: 'thinking' } as ChatAgentStatus);
        runAnimationFrames();

        expect(responseDiv.scrollToCalls).toHaveLength(scrollCallCountBeforeStatus);
        await view.onClose();
    });

    it('keeps an explicit Reasoning pause effective across queued frames and layout-only scrolls', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'stream reasoning without stealing scroll';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();

        const responseDiv = getResponseDiv(view);
        responseDiv.scrollHeight = 1000;
        responseDiv.clientHeight = 300;
        responseDiv.scrollTop = 100;
        const call = streamCalls[0];
        emitCanonical(call, canonicalEvent({ type: 'agent_start' }));
        emitCanonical(call, canonicalEvent({ type: 'turn_start' }));
        emitCanonical(call, canonicalEvent({
            type: 'message_start',
            message: assistantMessage('reasoning_pause_message', []),
        }));
        emitCanonical(call, canonicalEvent({
            type: 'message_update',
            messageId: 'reasoning_pause_message',
            update: { kind: 'thinking_delta', text: 'reasoning is streaming' },
        }));

        responseDiv.dispatchEvent('pointerdown');
        responseDiv.dispatchEvent('touchstart');
        const reasoningToggle = getElementByClass(responseDiv, 'thinking-reasoning-toggle');
        reasoningToggle.click();
        const scrollCallsAfterPause = responseDiv.scrollToCalls.length;
        runAnimationFrames(true);
        expect(responseDiv.scrollToCalls).toHaveLength(scrollCallsAfterPause);

        responseDiv.scrollTop = getResponseDiv(view).scrollHeight - responseDiv.clientHeight;
        responseDiv.dispatchEvent('scroll');
        emitCanonical(call, canonicalEvent({
            type: 'message_update',
            messageId: 'reasoning_pause_message',
            update: { kind: 'thinking_delta', text: ' and grows' },
        }));
        runAnimationFrames(true);
        expect(responseDiv.scrollToCalls).toHaveLength(scrollCallsAfterPause);

        responseDiv.dispatchEvent('pointerdown');
        responseDiv.scrollTop = responseDiv.scrollHeight - responseDiv.clientHeight;
        responseDiv.dispatchEvent('scroll');
        emitCanonical(call, canonicalEvent({
            type: 'message_update',
            messageId: 'reasoning_pause_message',
            update: { kind: 'thinking_delta', text: ' after return' },
        }));
        runAnimationFrames();
        expect(responseDiv.scrollToCalls.length).toBeGreaterThan(scrollCallsAfterPause);
        expect(responseDiv.scrollToCalls.at(-1)).toEqual({ top: 700, behavior: 'smooth' });

        await view.onClose();
    });

    it('keeps a manual upward scroll pause after intent expires and layout reaches the bottom', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'stream reasoning while user reads earlier content';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();

        const responseDiv = getResponseDiv(view);
        responseDiv.scrollHeight = 1000;
        responseDiv.clientHeight = 300;
        responseDiv.scrollTop = 0;
        const call = streamCalls[0];
        emitCanonical(call, canonicalEvent({ type: 'agent_start' }));
        emitCanonical(call, canonicalEvent({ type: 'turn_start' }));
        emitCanonical(call, canonicalEvent({
            type: 'message_start',
            message: assistantMessage('manual_scroll_pause_message', []),
        }));
        emitCanonical(call, canonicalEvent({
            type: 'message_update',
            messageId: 'manual_scroll_pause_message',
            update: { kind: 'thinking_delta', text: 'reasoning begins' },
        }));
        runAnimationFrames();

        jest.useFakeTimers({ doNotFake: ['setImmediate'] });
        responseDiv.dispatchEvent('pointerdown');
        responseDiv.dispatchEvent('touchstart');
        responseDiv.scrollTop = 100;
        responseDiv.dispatchEvent('scroll');
        jest.advanceTimersByTime(580);
        jest.useRealTimers();

        responseDiv.scrollTop = responseDiv.scrollHeight - responseDiv.clientHeight;
        responseDiv.dispatchEvent('scroll');
        const scrollCallsBeforeChunk = responseDiv.scrollToCalls.length;
        emitCanonical(call, canonicalEvent({
            type: 'message_update',
            messageId: 'manual_scroll_pause_message',
            update: { kind: 'thinking_delta', text: ' and grows' },
        }));
        runAnimationFrames();
        expect(responseDiv.scrollToCalls).toHaveLength(scrollCallsBeforeChunk);

        responseDiv.dispatchEvent('pointerdown');
        responseDiv.scrollTop = responseDiv.scrollHeight - responseDiv.clientHeight;
        responseDiv.dispatchEvent('scroll');
        emitCanonical(call, canonicalEvent({
            type: 'message_update',
            messageId: 'manual_scroll_pause_message',
            update: { kind: 'thinking_delta', text: ' after return' },
        }));
        runAnimationFrames();
        expect(responseDiv.scrollToCalls.length).toBeGreaterThan(scrollCallsBeforeChunk);
        expect(responseDiv.scrollToCalls.at(-1)).toEqual({ top: 700, behavior: 'smooth' });

        const scrollCallsAfterResume = responseDiv.scrollToCalls.length;
        responseDiv.scrollTop = 100;
        responseDiv.dispatchEvent('scroll');
        const scrollCallsBeforeSameGestureChunk = responseDiv.scrollToCalls.length;
        emitCanonical(call, canonicalEvent({
            type: 'message_update',
            messageId: 'manual_scroll_pause_message',
            update: { kind: 'thinking_delta', text: ' within one gesture' },
        }));
        runAnimationFrames();
        expect(responseDiv.scrollToCalls).toHaveLength(scrollCallsBeforeSameGestureChunk);
        expect(responseDiv.scrollToCalls.length).toBeGreaterThanOrEqual(scrollCallsAfterResume);

        await view.onClose();
    });

    it('ignores stale callbacks after Stop and sends the next draft with clean history', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        const textArea = getTextArea(containerEl);
        textArea.value = 'write a long answer';
        const askButton = getButtonByText(containerEl, 'Ask');
        const cancelButton = getButtonByClass(containerEl, 'cancel-button');
        void askButton.click();
        await flushPromises();

        expect(streamCalls).toHaveLength(1);
        expectHidden(askButton, 'send-button-visible', 'send-button-hidden');
        expectVisible(cancelButton, 'cancel-button-visible', 'cancel-button-hidden');
        const call = streamCalls[0];
        cancelButton.click();

        expect(call.signal?.aborted).toBe(true);
        expectVisible(askButton, 'send-button-visible', 'send-button-hidden');
        expectHidden(cancelButton, 'cancel-button-visible', 'cancel-button-hidden');
        call.options.onStatus?.({ type: 'thinking' } as ChatAgentStatus);
        call.onChunk('late chunk');
        call.reject(new DOMException('Aborted', 'AbortError'));
        await flushPromises();
        await flushPromises();

        expect(view.chatHistory).toEqual([]);
        expect(askButton.disabled).toBe(true);
        expect(allText(containerEl)).toContain('Generation cancelled');
        expect(allText(containerEl)).not.toContain('late chunk');
        expect(allText(containerEl)).not.toContain('Deciding what context to use');

        textArea.value = 'after cancel recovery prompt';
        expect(askButton.disabled).toBe(false);
        void askButton.click();
        await flushPromises();

        expect(streamCalls).toHaveLength(2);
        expect(streamCalls[1].prompt).toBe('after cancel recovery prompt');
        expect(streamCalls[1].chatHistory).toEqual([]);
        streamCalls[1].onChunk('PA_CANCEL_RECOVERY_OK');
        streamCalls[1].resolve();
        await flushPromises();
        await flushPromises();
        runAnimationFrames(true);

        expect(view.chatHistory.map(({ hostProvenance: _provenance, runSourceSelection: _selection, inputLineage: _lineage, ...message }) => message)).toEqual([
            { role: 'user', content: 'after cancel recovery prompt' },
            { role: 'assistant', content: 'PA_CANCEL_RECOVERY_OK' },
        ]);
        expect(allText(containerEl)).toContain('after cancel recovery prompt');
        expect(allText(containerEl)).toContain('PA_CANCEL_RECOVERY_OK');
    });

    it('commits successful user and assistant messages as one model-history pair', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'summarize this note';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();

        expect(streamCalls).toHaveLength(1);
        expect(streamCalls[0].chatHistory).toEqual([]);
        streamCalls[0].onChunk('summary answer');
        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();
        runAnimationFrames(true);

        expect(view.chatHistory.map(({ hostProvenance: _provenance, runSourceSelection: _selection, inputLineage: _lineage, ...message }) => message)).toEqual([
            { role: 'user', content: 'summarize this note' },
            { role: 'assistant', content: 'summary answer' },
        ]);
        expect(allText(containerEl)).toContain('summarize this note');
        expect(allText(containerEl)).toContain('summary answer');
        expect(view.chatHistory[0].hostProvenance).toMatchObject({ version: 1, kind: 'ordinary_user_statement' });
        expect(view.chatHistory[1].hostProvenance).toMatchObject({ version: 1, kind: 'ai_draft' });
        expect(view.chatHistory[0].hostProvenance?.messageId).not.toBe(view.chatHistory[1].hostProvenance?.messageId);
        expect(view.chatHistory[0].inputLineage).toMatchObject({ completeness: 'complete',
            dependencies: [{ kind: 'user-text', messageId: view.chatHistory[0].hostProvenance?.messageId }] });
        expect(view.chatHistory[1].inputLineage).toMatchObject({ completeness: 'unknown' });

        getTextArea(containerEl).value = 'follow up';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();

        expect(streamCalls).toHaveLength(2);
        expect(streamCalls[1].chatHistory).toMatchObject([
            { role: 'user', content: 'summarize this note' },
            { role: 'assistant', content: 'summary answer' },
        ]);
        expect(streamCalls[1].chatHistory).not.toBe(view.chatHistory);
        expect(streamCalls[1].chatHistory?.[0]).not.toBe(view.chatHistory[0]);
        expect(streamCalls[1].chatHistory?.[1]).not.toBe(view.chatHistory[1]);
    });

    it('offers Share Card only for a completed assistant message and uses its latest content and source path', async () => {
        const { view, containerEl, app } = createView({ withMarkdownLeaf: true });
        await view.onOpen();

        getTextArea(containerEl).value = 'share this answer';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();

        expect(getButtonsByClass(containerEl, 'share-card-message-button')).toHaveLength(0);
        streamCalls[0].onChunk('first part');
        streamCalls[0].onChunk('first part\n\nlatest part');
        await flushPromises();
        expect(getButtonsByClass(containerEl, 'share-card-message-button')).toHaveLength(0);

        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();

        const shareButtons = getButtonsByClass(containerEl, 'share-card-message-button');
        expect(shareButtons).toHaveLength(1);
        expect(getButtonsByClass(getElementByClass(containerEl, 'user'), 'share-card-message-button'))
            .toHaveLength(0);
        shareButtons[0].click();

        expect(mockShareCardModalConstructor).toHaveBeenCalledWith(app, {
            content: 'first part\n\nlatest part',
            source: 'chat',
            sourceLabel: 'PA Chat',
            resourceContext: { basePath: '0.unsorted/Dog.md' },
        });
        expect(mockShareCardModalOpen).toHaveBeenCalledTimes(1);
    });

    it('does not offer Share Card for a non-empty canonical incomplete answer', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'share only if complete';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        const call = streamCalls[0];
        emitCanonical(call, canonicalEvent({
            type: 'agent_start',
            runId: 'run_incomplete_share',
            scope: 'run',
            turnId: '__run__',
        }));
        emitCanonical(call, canonicalEvent({
            type: 'turn_start',
            runId: 'run_incomplete_share',
            turnId: 'turn_incomplete_share',
            scope: 'turn',
        }));
        emitCanonical(call, canonicalEvent({
            type: 'message_end',
            runId: 'run_incomplete_share',
            turnId: 'turn_incomplete_share',
            scope: 'turn',
            message: assistantMessage('assistant_incomplete_share', [{
                type: 'text',
                text: 'Partial but non-empty answer.',
            }]),
        }));
        emitCanonical(call, canonicalEvent({
            type: 'turn_end',
            runId: 'run_incomplete_share',
            turnId: 'turn_incomplete_share',
            scope: 'turn',
            status: 'incomplete',
        }));
        emitCanonical(call, canonicalEvent({
            type: 'agent_end',
            runId: 'run_incomplete_share',
            scope: 'run',
            turnId: '__run__',
            status: 'incomplete',
            metadata: { finalTurnId: 'turn_incomplete_share' },
        }));
        call.resolve();
        await flushPromises();
        await flushPromises();

        expect(view.chatHistory[1].content).toBe('Partial but non-empty answer.');
        expect(view.chatHistory[1].shareCardEligible).toBe(false);
        expect(getButtonsByClass(containerEl, 'share-card-message-button')).toHaveLength(0);
    });

    it.each(['aborted', 'error'] as const)(
        'does not offer Share Card for a non-empty canonical %s answer',
        async (status) => {
            const { view, containerEl, plugin } = createView();
            const target = getChatNotificationTarget(plugin);
            await view.onOpen();

            getTextArea(containerEl).value = `share only if not ${status}`;
            void getButtonByText(containerEl, 'Ask').click();
            await flushPromises();
            const call = streamCalls[0];
            emitCanonical(call, canonicalEvent({
                type: 'agent_start',
                runId: `run_${status}_share`,
                scope: 'run',
                turnId: '__run__',
            }));
            emitCanonical(call, canonicalEvent({
                type: 'turn_start',
                runId: `run_${status}_share`,
                turnId: `turn_${status}_share`,
                scope: 'turn',
            }));
            emitCanonical(call, canonicalEvent({
                type: 'message_end',
                runId: `run_${status}_share`,
                turnId: `turn_${status}_share`,
                scope: 'turn',
                message: assistantMessage(`assistant_${status}_share`, [{
                    type: 'text',
                    text: `${status} but non-empty answer.`,
                }]),
            }));
            emitCanonical(call, canonicalEvent({
                type: 'turn_end',
                runId: `run_${status}_share`,
                turnId: `turn_${status}_share`,
                scope: 'turn',
                status,
            }));
            emitCanonical(call, canonicalEvent({
                type: 'agent_end',
                runId: `run_${status}_share`,
                scope: 'run',
                turnId: '__run__',
                status,
                metadata: { finalTurnId: `turn_${status}_share` },
            }));
            call.resolve();
            await flushPromises();
            await flushPromises();

            expect(view.chatHistory[1].content).toBe(`${status} but non-empty answer.`);
            expect(view.chatHistory[1].shareCardEligible).toBe(false);
            expect(getButtonsByClass(containerEl, 'share-card-message-button')).toHaveLength(0);
        },
    );

    it('offers Share Card for a completed-with-warning canonical answer', async () => {
        const { view, containerEl, app } = createView({ withMarkdownLeaf: true });
        await view.onOpen();

        getTextArea(containerEl).value = 'share warning completion';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        const call = streamCalls[0];
        emitCanonical(call, canonicalEvent({ type: 'agent_start' }));
        emitCanonical(call, canonicalEvent({ type: 'turn_start' }));
        emitCanonical(call, canonicalEvent({
            type: 'message_end',
            message: assistantMessage('assistant_warning_share', [{
                type: 'text',
                text: 'Completed answer with a warning.',
            }]),
        }));
        emitCanonical(call, canonicalEvent({
            type: 'turn_end',
            status: 'completed_with_warning',
        }));
        emitCanonical(call, canonicalEvent({
            type: 'agent_end',
            status: 'completed_with_warning',
            metadata: {
                warnings: [{
                    type: 'required_capability_missing',
                    capability: 'webSearch',
                }],
            },
        }));
        call.resolve();
        await flushPromises();
        await flushPromises();

        const shareButton = getButtonsByClass(containerEl, 'share-card-message-button')[0];
        expect(shareButton).toBeDefined();
        shareButton.click();
        expect(mockShareCardModalConstructor).toHaveBeenCalledWith(app, {
            content: 'Completed answer with a warning.',
            source: 'chat',
            sourceLabel: 'PA Chat',
            resourceContext: { basePath: '0.unsorted/Dog.md' },
        });
    });

    it.each([
        'provider_error',
        'assistant_idle_timeout',
        'wall_clock_exceeded',
    ])('does not offer Share Card for partial canonical output with %s', async (warningType) => {
        const { view, containerEl } = createView({ withMarkdownLeaf: true });
        await view.onOpen();

        getTextArea(containerEl).value = 'share interrupted completion';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        const call = streamCalls[0];
        emitCanonical(call, canonicalEvent({ type: 'agent_start' }));
        emitCanonical(call, canonicalEvent({ type: 'turn_start' }));
        emitCanonical(call, canonicalEvent({
            type: 'message_end',
            message: assistantMessage('assistant_partial_share', [{
                type: 'text',
                text: 'Partial answer.',
            }]),
        }));
        emitCanonical(call, canonicalEvent({
            type: 'turn_end',
            status: 'completed_with_warning',
            metadata: { diagnostics: [{ type: warningType }] },
        }));
        emitCanonical(call, canonicalEvent({
            type: 'agent_end',
            status: 'completed_with_warning',
        }));
        call.resolve();
        await flushPromises();
        await flushPromises();

        expect(view.chatHistory[1].content).toBe('Partial answer.');
        expect(view.chatHistory[1].shareCardEligible).toBe(false);
        expect(getButtonsByClass(containerEl, 'share-card-message-button')).toHaveLength(0);
    });

    it('shows a selected-text hint when the active Markdown editor has a selection', async () => {
        const { view, containerEl, editor } = createView({ withMarkdownLeaf: true });
        (editor as typeof editor & { getSelection: () => string }).getSelection = jest.fn(() => 'selected text');

        await view.onOpen();
        await new Promise((resolve) => setTimeout(resolve, 0));

        const hint = getElementByClass(containerEl, 'pa-chat-selection-hint');
        expect(hint.hidden).toBe(false);
        expect(allText(hint)).toContain('You have text selected');
    });

    it('shows a live assistant placeholder before the first response chunk and reuses it without a side loader', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'slow mobile answer';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();

        const liveUserMessage = getElementByClass(containerEl, 'user');
        const liveAssistantMessages = getElementsByClass(containerEl, 'assistant');
        expect(liveAssistantMessages).toHaveLength(1);
        const liveAssistantMessage = liveAssistantMessages[0];
        expect(allText(liveAssistantMessages[0])).toContain('Assistant');
        const userRole = getElementByClass(liveUserMessage, 'message-role');
        const userIdenticon = getElementByClass(userRole, 'pa-chat-role-identicon-user');
        expect(userIdenticon.tagName).toBe('span');
        expect(userIdenticon.getAttribute('aria-hidden')).toBe('true');
        expect(userIdenticon.style.getPropertyValue('--pa-chat-role-identicon-fill')).toMatch(/^var\(--pa-chat-role-identicon-/);
        const userIdenticonSvg = getElementByClass(userIdenticon, 'pa-chat-role-identicon-svg');
        expect(userIdenticonSvg.tagName).toBe('svg');
        expect(userIdenticonSvg.namespaceURI).toBe('http://www.w3.org/2000/svg');
        expect(userIdenticonSvg.getAttribute('shape-rendering')).toBe('crispEdges');
        expect(userIdenticonSvg.getAttribute('fill')).toBe('none');
        expect(getElementsByClass(userIdenticon, 'pa-chat-role-identicon-cell').length).toBeGreaterThan(0);
        expect(getElementsByClass(userIdenticon, 'pa-chat-role-identicon-empty-scan')).toHaveLength(0);
        expect(userRole.children[0]).toBe(userIdenticon);
        const assistantRole = getElementByClass(liveAssistantMessages[0], 'message-role');
        const assistantIdenticon = getElementByClass(assistantRole, 'pa-chat-role-identicon-assistant');
        expect(assistantIdenticon.tagName).toBe('span');
        expect(assistantIdenticon.classList.contains('pa-chat-role-identicon-active')).toBe(true);
        expect(assistantIdenticon.style.getPropertyValue('--pa-chat-role-identicon-fill')).toMatch(/^var\(--pa-chat-role-identicon-/);
        const assistantIdenticonSvg = getElementByClass(assistantIdenticon, 'pa-chat-role-identicon-svg');
        expect(assistantIdenticonSvg.tagName).toBe('svg');
        expect(assistantIdenticonSvg.namespaceURI).toBe('http://www.w3.org/2000/svg');
        expect(assistantIdenticonSvg.getAttribute('shape-rendering')).toBe('crispEdges');
        expect(getElementsByClass(assistantIdenticon, 'pa-chat-role-identicon-filled-scan').length).toBeGreaterThan(0);
        expect(getElementsByClass(assistantIdenticon, 'pa-chat-role-identicon-empty-scan').length).toBeGreaterThan(0);
        expect(getElementsByClass(assistantIdenticon, 'pa-chat-role-identicon-cell')).toHaveLength(25);
        expect(assistantRole.children[0]).toBe(assistantIdenticon);
        expect(getElementsByClass(assistantRole, 'pa-chat-role-loader-assistant')).toHaveLength(0);
        expect(walk(liveAssistantMessages[0], (el) => el.tagName === 'l-bouncy-arc')).toBeNull();
        expect(liveUserMessage.classList.contains('llm-message-enter')).toBe(true);
        expect(liveAssistantMessage.classList.contains('llm-message-enter')).toBe(true);

        streamCalls[0].onChunk('partial answer');
        await flushPromises();
        await flushPromises();
        runAnimationFrames();
        await flushPromises();

        expect(getElementsByClass(containerEl, 'assistant')).toHaveLength(1);
        expect(allText(containerEl)).toContain('partial answer');

        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();

        expect(view.chatHistory.map(({ hostProvenance: _provenance, runSourceSelection: _selection, inputLineage: _lineage, ...message }) => message)).toEqual([
            { role: 'user', content: 'slow mobile answer' },
            { role: 'assistant', content: 'partial answer' },
        ]);
        expect(getElementsByClass(containerEl, 'assistant')).toHaveLength(1);
        expect(getElementByClass(containerEl, 'assistant')).toBe(liveAssistantMessage);
        expect(getElementByClass(containerEl, 'user')).toBe(liveUserMessage);
        expect(getElementsByClass(containerEl, 'pa-chat-role-loader-assistant')).toHaveLength(0);
        expect(liveAssistantMessage.getAttribute('aria-busy')).toBeNull();
        expect(assistantIdenticon.classList.contains('pa-chat-role-identicon-active')).toBe(false);
        expect(getElementsByClass(assistantIdenticon, 'pa-chat-role-identicon-empty-scan')).toHaveLength(0);
        expect(getElementsByClass(assistantIdenticon, 'pa-chat-role-identicon-filled-scan')).toHaveLength(0);
        expect(getButtonsByClass(containerEl, 'delete-message-button')).toHaveLength(2);
        expect(getButtonsByClass(containerEl, 'add-to-editor-message-button')).toHaveLength(1);
    });

    it('defers live Mermaid rendering and wraps the final diagram with a viewer button', async () => {
        const renderedMarkdown: string[] = [];
        let openedModal: { modalEl: MockElement; contentEl: MockElement } | null = null;
        const loadedOwners = new WeakSet<Component>();
        jest.spyOn(Component.prototype, 'load').mockImplementation(function (this: Component) {
            loadedOwners.add(this);
        });
        const modalOpenSpy = jest.spyOn(Modal.prototype, 'open').mockImplementation(function (this: Modal) {
            const modal = this as unknown as { modalEl: MockElement; contentEl: MockElement; onOpen: () => void };
            modal.modalEl = new MockElement('div');
            modal.contentEl = new MockElement('div');
            openedModal = { modalEl: modal.modalEl, contentEl: modal.contentEl };
            modal.onOpen();
        });
        Object.defineProperty(globalThis, 'document', {
            configurable: true,
            value: withMockDomHelpers({
                createElement: (tagName: string) => new MockElement(tagName),
            }),
        });
        (MarkdownRenderer.render as unknown as jest.Mock<(app: unknown, markdown: string, el: MockElement, sourcePath?: string, owner?: Component) => void | Promise<void>>).mockImplementation((_app: unknown, markdown: string, el: MockElement, _sourcePath?: string, owner?: Component) => {
            renderedMarkdown.push(markdown);
            if (markdown.includes('```mermaid') && !markdown.includes('A --> B')) {
                throw new Error('incomplete Mermaid');
            }
            el.setText(markdown);
            if (markdown.includes('```mermaid')) {
                expect(owner).toBeDefined();
                expect(owner ? loadedOwners.has(owner) : false).toBe(true);
                el.createDiv({ cls: 'block-language-mermaid' });
            }
        });
        const { view, containerEl, app } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'draw a graph';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();

        streamCalls[0].onChunk('```mermaid\ngraph TD\nA -->');
        await flushPromises();
        await flushPromises();
        runAnimationFrames();
        await flushPromises();

        expect(renderedMarkdown[renderedMarkdown.length - 1]).toContain('```text');
        expect(renderedMarkdown[renderedMarkdown.length - 1]).not.toContain('```mermaid');
        expect(allText(containerEl)).not.toContain('Could not render message');
        expect(app.saveLocalStorage.mock.calls.filter(([key]) => key === 'mermaid-vault-trust')).toEqual([]);
        expect(app.workspace.trigger.mock.calls.filter(([eventName]) => eventName === 'post-processor-change')).toEqual([]);

        streamCalls[0].onChunk('```mermaid\ngraph TD\nA --> B\n```');
        await flushPromises();
        await flushPromises();
        runAnimationFrames();
        await flushPromises();

        expect(renderedMarkdown[renderedMarkdown.length - 1]).toContain('```text');

        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();

        expect(renderedMarkdown[renderedMarkdown.length - 1]).toContain('```mermaid');
        expect(app.saveLocalStorage.mock.calls.filter(([key]) => key === 'mermaid-vault-trust'))
            .toEqual([['mermaid-vault-trust', true]]);
        expect(app.workspace.trigger.mock.calls.filter(([eventName]) => eventName === 'post-processor-change'))
            .toEqual([['post-processor-change']]);
        expect(getElementByClass(containerEl, 'pa-chat-mermaid-shell')).toBeTruthy();
        expect(getElementByClass(containerEl, 'pa-chat-mermaid-viewport')).toBeTruthy();
        const openButtons = getButtonsByClass(containerEl, 'pa-chat-mermaid-open-button');
        expect(openButtons).toHaveLength(1);
        openButtons[0].click();
        await flushPromises();

        expect(modalOpenSpy).toHaveBeenCalled();
        expect(openedModal).not.toBeNull();
        const modal = openedModal as unknown as { modalEl: MockElement; contentEl: MockElement };
        expect(modal.modalEl.getAttribute('aria-labelledby')).toMatch(/^pa-chat-mermaid-modal-title-/);
        expect(getElementByClass(modal.contentEl, 'pa-chat-mermaid-modal-viewport')).toBeTruthy();
        expect(renderedMarkdown[renderedMarkdown.length - 1]).toContain('```mermaid');
        expect(app.saveLocalStorage.mock.calls.filter(([key]) => key === 'mermaid-vault-trust'))
            .toEqual([['mermaid-vault-trust', true]]);
        expect(app.workspace.trigger.mock.calls.filter(([eventName]) => eventName === 'post-processor-change'))
            .toEqual([['post-processor-change']]);
        expect(view.chatHistory.map(({ hostProvenance: _provenance, runSourceSelection: _selection, inputLineage: _lineage, ...message }) => message)).toEqual([
            { role: 'user', content: 'draw a graph' },
            { role: 'assistant', content: '```mermaid\ngraph TD\nA --> B\n```' },
        ]);
        modalOpenSpy.mockRestore();
    });

    it('keeps raw Chat content separate from the Markdown table display copy', async () => {
        const { view, containerEl } = createView();
        const renderedMarkdown: string[] = [];
        (MarkdownRenderer.render as unknown as jest.Mock<(app: unknown, markdown: string, el: MockElement) => void | Promise<void>>)
            .mockImplementation((_app, markdown, el) => {
                renderedMarkdown.push(markdown);
                el.setText(markdown);
            });
        await view.onOpen();

        const content = 'Comparison:\n| Name | Value |\n| --- | --- |\n| Alpha | 1 |';
        const displayMarkdown = 'Comparison:\n\n| Name | Value |\n| --- | --- |\n| Alpha | 1 |';
        getTextArea(containerEl).value = 'show a table';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].onChunk(content);
        await flushPromises();
        await flushPromises();
        streamCalls[0].resolve();
        await waitForTurnCompletion(view);

        expect(renderedMarkdown.filter(markdown => markdown !== 'show a table')).toEqual([displayMarkdown]);
        expect(view.chatHistory.map(({ hostProvenance: _provenance, runSourceSelection: _selection, inputLineage: _lineage, ...message }) => message)).toEqual([
            { role: 'user', content: 'show a table' },
            { role: 'assistant', content },
        ]);
        getButtonByClass(getElementByClass(containerEl, 'assistant'), 'copy-message-button').click();
        expect(navigator.clipboard.writeText).toHaveBeenLastCalledWith(content);
    });

    it('uses the same table display copy when deferred Mermaid rendering falls back', async () => {
        const { view, containerEl } = createView();
        const renderedMarkdown: string[] = [];
        (MarkdownRenderer.render as unknown as jest.Mock<(app: unknown, markdown: string, el: MockElement) => void | Promise<void>>)
            .mockImplementation((_app, markdown, el) => {
                renderedMarkdown.push(markdown);
                if (markdown.includes('```mermaid')) throw new Error('native Mermaid failed');
                el.setText(markdown);
            });
        await view.onOpen();

        const content = [
            'Comparison:',
            '| Name | Value |',
            '| --- | --- |',
            '| Alpha | 1 |',
            '',
            '```mermaid',
            'graph TD',
            'A --> B',
            '```',
        ].join('\n');
        const displayMarkdown = content.replace('Comparison:\n', 'Comparison:\n\n');
        const deferredDisplayMarkdown = displayMarkdown.replace('```mermaid', '```text');
        getTextArea(containerEl).value = 'show a table and graph';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].onChunk(content);
        await flushPromises();
        await flushPromises();
        streamCalls[0].resolve();
        await waitForTurnCompletion(view);

        expect(renderedMarkdown.filter(markdown => markdown !== 'show a table and graph'))
            .toEqual([deferredDisplayMarkdown, displayMarkdown, deferredDisplayMarkdown]);
        expect(view.chatHistory.map(({ hostProvenance: _provenance, runSourceSelection: _selection, inputLineage: _lineage, ...message }) => message)).toEqual([
            { role: 'user', content: 'show a table and graph' },
            { role: 'assistant', content },
        ]);
    });

    it('renders final Mermaid in the attached message DOM with the current note source path', async () => {
        const loadedOwners = new WeakSet<Component>();
        jest.spyOn(Component.prototype, 'load').mockImplementation(function (this: Component) {
            loadedOwners.add(this);
        });
        const finalMermaidRenderCalls: Array<{
            attachedToMessageContent: boolean;
            ownerLoaded: boolean;
            sourcePath: string | undefined;
        }> = [];
        Object.defineProperty(globalThis, 'document', {
            configurable: true,
            value: withMockDomHelpers({
                createElement: (tagName: string) => new MockElement(tagName),
            }),
        });
        (MarkdownRenderer.render as unknown as jest.Mock<(app: unknown, markdown: string, el: MockElement, sourcePath?: string, owner?: Component) => void | Promise<void>>).mockImplementation((_app: unknown, markdown: string, el: MockElement, sourcePath?: string, owner?: Component) => {
            el.setText(markdown);
            if (markdown.includes('```mermaid')) {
                finalMermaidRenderCalls.push({
                    attachedToMessageContent: Boolean(el.parentElement?.classList.contains('message-content')),
                    ownerLoaded: owner ? loadedOwners.has(owner) : false,
                    sourcePath,
                });
                el.createDiv({ cls: 'block-language-mermaid' });
            }
        });
        const { view, containerEl, app } = createView({ withMarkdownLeaf: true });
        await view.onOpen();

        const content = '```mermaid\ngraph TD\nA --> B\n```';
        getTextArea(containerEl).value = 'draw a graph';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        app.workspace.getActiveFile.mockReturnValue({ path: '0.unsorted/Cat.md', basename: 'Cat', extension: 'md' });

        streamCalls[0].onChunk(content);
        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();

        expect(finalMermaidRenderCalls).toEqual([
            {
                attachedToMessageContent: true,
                ownerLoaded: true,
                sourcePath: '0.unsorted/Dog.md',
            },
        ]);
        expect(getButtonsByClass(containerEl, 'pa-chat-mermaid-open-button')).toHaveLength(1);
        expect(view.chatHistory.map(({ hostProvenance: _provenance, runSourceSelection: _selection, inputLineage: _lineage, ...message }) => message)).toEqual([
            { role: 'user', content: 'draw a graph' },
            { role: 'assistant', content },
        ]);
    });

    it('wraps Mermaid containers that appear after the rendered buffer is attached', async () => {
        const mermaidBuffer: { current: MockElement | null } = { current: null };
        const mutationCallbacks: MutationCallback[] = [];
        const resizeCallbacks: ResizeObserverCallback[] = [];
        class MockMutationObserver {
            readonly observe = jest.fn();
            readonly disconnect = jest.fn();

            constructor(callback: MutationCallback) {
                mutationCallbacks.push(callback);
            }
        }
        class MockResizeObserver {
            readonly observe = jest.fn();
            readonly disconnect = jest.fn();

            constructor(callback: ResizeObserverCallback) {
                resizeCallbacks.push(callback);
            }
        }
        Object.defineProperty(globalThis, 'document', {
            configurable: true,
            value: withMockDomHelpers({
                createElement: (tagName: string) => new MockElement(tagName),
            }),
        });
        Object.defineProperty(globalThis, 'MutationObserver', {
            configurable: true,
            value: MockMutationObserver,
        });
        Object.defineProperty(globalThis, 'ResizeObserver', {
            configurable: true,
            value: MockResizeObserver,
        });
        (MarkdownRenderer.render as unknown as jest.Mock<(app: unknown, markdown: string, el: MockElement) => void | Promise<void>>).mockImplementation((_app: unknown, markdown: string, el: MockElement) => {
            el.setText(markdown);
            if (markdown.includes('```mermaid')) {
                mermaidBuffer.current = el;
            }
        });
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'draw a graph';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();

        streamCalls[0].onChunk('```mermaid\ngraph TD\nA --> B\n```');
        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();

        expect(getElementsByClass(containerEl, 'pa-chat-mermaid-shell')).toHaveLength(0);
        expect(mutationCallbacks).toHaveLength(1);
        runAnimationFrames();
        runAnimationFrames();
        runAnimationFrames();
        await flushPromises();
        expect(getElementsByClass(containerEl, 'pa-chat-mermaid-shell')).toHaveLength(0);

        expect(mermaidBuffer.current).not.toBeNull();
        const attachedMermaidBuffer = mermaidBuffer.current;
        if (!attachedMermaidBuffer) throw new Error('Mermaid buffer was not captured');
        const responseDiv = getResponseDiv(view);
        responseDiv.scrollHeight = 1200;
        responseDiv.clientHeight = 320;
        responseDiv.scrollLeft = 64;
        const scrollCallCountBeforeEnhancement = responseDiv.scrollToCalls.length;
        const mermaidDiagram = attachedMermaidBuffer.createDiv({ cls: 'block-language-mermaid' });
        mutationCallbacks[0]([
            {
                type: 'childList',
                target: attachedMermaidBuffer,
                addedNodes: [mermaidDiagram],
            } as unknown as MutationRecord,
        ], {} as MutationObserver);
        await flushPromises();
        expect(getElementsByClass(containerEl, 'pa-chat-mermaid-shell')).toHaveLength(0);
        runAnimationFrames();
        await flushPromises();

        expect(getElementsByClass(containerEl, 'pa-chat-mermaid-shell')).toHaveLength(1);
        expect(getButtonsByClass(containerEl, 'pa-chat-mermaid-open-button')).toHaveLength(1);
        expect(responseDiv.scrollLeft).toBe(0);
        runAnimationFrames();
        await flushPromises();
        expect(responseDiv.scrollToCalls.length).toBeGreaterThan(scrollCallCountBeforeEnhancement);
        const enhancementScrollCalls = responseDiv.scrollToCalls.slice(scrollCallCountBeforeEnhancement);
        expect(enhancementScrollCalls).toContainEqual({ top: 880, behavior: 'auto' });
        expect(enhancementScrollCalls).not.toContainEqual({ top: 1200, behavior: 'auto' });
        expect(resizeCallbacks.length).toBeGreaterThan(0);
        responseDiv.scrollHeight = 1600;
        responseDiv.clientHeight = 320;
        const scrollCallCountBeforeResize = responseDiv.scrollToCalls.length;
        resizeCallbacks.forEach((callback) => {
            callback([], {} as ResizeObserver);
        });
        runAnimationFrames();
        await flushPromises();
        expect(responseDiv.scrollToCalls.slice(scrollCallCountBeforeResize)).toContainEqual({
            top: 1280,
            behavior: 'auto',
        });
        expect(view.chatHistory.map(({ hostProvenance: _provenance, runSourceSelection: _selection, inputLineage: _lineage, ...message }) => message)).toEqual([
            { role: 'user', content: 'draw a graph' },
            { role: 'assistant', content: '```mermaid\ngraph TD\nA --> B\n```' },
        ]);
    });

    it('maps multiple Mermaid viewer buttons to the matching source', async () => {
        const renderedMarkdown: string[] = [];
        let openedModal: { modalEl: MockElement; contentEl: MockElement } | null = null;
        const modalOpenSpy = jest.spyOn(Modal.prototype, 'open').mockImplementation(function (this: Modal) {
            const modal = this as unknown as { modalEl: MockElement; contentEl: MockElement; onOpen: () => void };
            modal.modalEl = new MockElement('div');
            modal.contentEl = new MockElement('div');
            openedModal = { modalEl: modal.modalEl, contentEl: modal.contentEl };
            modal.onOpen();
        });
        Object.defineProperty(globalThis, 'document', {
            configurable: true,
            value: withMockDomHelpers({
                createElement: (tagName: string) => new MockElement(tagName),
            }),
        });
        (MarkdownRenderer.render as unknown as jest.Mock<(app: unknown, markdown: string, el: MockElement) => void | Promise<void>>).mockImplementation((_app: unknown, markdown: string, el: MockElement) => {
            renderedMarkdown.push(markdown);
            el.setText(markdown);
            const mermaidFenceCount = markdown.match(/```mermaid/g)?.length ?? 0;
            for (let index = 0; index < mermaidFenceCount; index += 1) {
                const wrapper = el.createDiv({ cls: 'block-language-mermaid' });
                wrapper.createDiv({ cls: 'mermaid' });
            }
        });
        const { view, containerEl } = createView();
        await view.onOpen();

        const response = [
            '```mermaid',
            'graph TD',
            'A --> B',
            '```',
            '',
            '```mermaid',
            'graph TD',
            'B --> C',
            '```',
        ].join('\n');
        getTextArea(containerEl).value = 'draw two graphs';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();

        streamCalls[0].onChunk(response);
        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();

        const openButtons = getButtonsByClass(containerEl, 'pa-chat-mermaid-open-button');
        expect(openButtons).toHaveLength(2);
        openButtons[1].click();
        await flushPromises();

        expect(modalOpenSpy).toHaveBeenCalledTimes(1);
        expect(openedModal).not.toBeNull();
        expect(renderedMarkdown[renderedMarkdown.length - 1]).toContain('B --> C');
        expect(renderedMarkdown[renderedMarkdown.length - 1]).not.toContain('A --> B');
        expect(view.chatHistory.map(({ hostProvenance: _provenance, runSourceSelection: _selection, inputLineage: _lineage, ...message }) => message)).toEqual([
            { role: 'user', content: 'draw two graphs' },
            { role: 'assistant', content: response },
        ]);
        modalOpenSpy.mockRestore();
    });

    it('B-180 stops active Mermaid frames after stable sizes and respects a later user pause', async () => {
        const mutationCallbacks: MutationCallback[] = [];
        const resizeCallbacks: ResizeObserverCallback[] = [];
        const mutationObserverTargets = new Map<MutationCallback, MockElement[]>();
        const resizeObserverTargets = new Map<ResizeObserverCallback, MockElement[]>();
        class MockMutationObserver {
            readonly observe: jest.Mock<(target: MockElement) => void>;
            readonly disconnect = jest.fn();

            constructor(callback: MutationCallback) {
                this.observe = jest.fn((target: MockElement) => {
                    const targets = mutationObserverTargets.get(callback) ?? [];
                    targets.push(target);
                    mutationObserverTargets.set(callback, targets);
                });
                mutationCallbacks.push(callback);
                mutationObserverTargets.set(callback, []);
            }
        }
        class MockResizeObserver {
            readonly observe: jest.Mock<(target: MockElement) => void>;
            readonly disconnect = jest.fn();

            constructor(callback: ResizeObserverCallback) {
                this.observe = jest.fn((target: MockElement) => {
                    const targets = resizeObserverTargets.get(callback) ?? [];
                    targets.push(target);
                    resizeObserverTargets.set(callback, targets);
                });
                resizeCallbacks.push(callback);
                resizeObserverTargets.set(callback, []);
            }
        }
        Object.defineProperty(globalThis, 'document', {
            configurable: true,
            value: withMockDomHelpers({
                createElement: (tagName: string) => new MockElement(tagName),
            }),
        });
        Object.defineProperty(globalThis, 'MutationObserver', {
            configurable: true,
            value: MockMutationObserver,
        });
        Object.defineProperty(globalThis, 'ResizeObserver', {
            configurable: true,
            value: MockResizeObserver,
        });
        const nativeRender = MarkdownRenderer.render as unknown as jest.Mock<
            (app: unknown, markdown: string, el: MockElement) => void | Promise<void>
        >;
        nativeRender
            .mockImplementation((_app, markdown, el) => {
                el.setText(markdown);
            });

        const { view, containerEl } = createView();
        await view.onOpen();
        getTextArea(containerEl).value = 'draw a delayed graph';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].onChunk('```mermaid\ngraph TD\nA --> B\n```');
        await flushPromises();
        streamCalls[0].resolve();
        await waitForTurnCompletion(view);
        await flushPromises();
        await flushPromises();
        runAnimationFrames(true);

        const assistantMessage = getElementsByClass(containerEl, 'assistant')[0];
        if (!assistantMessage) throw new Error('Mermaid assistant message was not rendered');
        const messageContent = getElementByClass(assistantMessage, 'message-content');
        const attachedBuffer = (nativeRender.mock.calls as Array<[unknown, string, MockElement]>)
            .filter(([, markdown]) => markdown.includes('```mermaid'))
            .at(-1)?.[2];
        if (!attachedBuffer || attachedBuffer.parentElement !== messageContent) {
            throw new Error('final Mermaid buffer was not attached to its message');
        }
        const mermaidResizeCallbacks = resizeCallbacks.filter(callback => {
            const targets = resizeObserverTargets.get(callback) ?? [];
            return targets.includes(assistantMessage) && targets.includes(messageContent);
        });
        expect(mermaidResizeCallbacks).toHaveLength(1);
        const stableEntries = [assistantMessage, messageContent].map(target => ({
            target,
            contentRect: { x: 0, y: 0, top: 0, left: 0, right: 100, bottom: 50, width: 100, height: 50, toJSON: () => ({}) },
        })) as unknown as ResizeObserverEntry[];
        mermaidResizeCallbacks.forEach(callback => callback(stableEntries, {} as ResizeObserver));
        expect(animationFrames.length).toBeGreaterThan(0);
        expect(animationFrames.length).toBeLessThanOrEqual(3);
        for (let frame = 0; frame < 3; frame++) {
            runAnimationFrames();
        }
        expect(animationFrames.some(frame => !frame.cancelled)).toBe(false);

        const responseDiv = getResponseDiv(view);
        responseDiv.scrollHeight = 1200;
        responseDiv.clientHeight = 320;
        responseDiv.scrollTop = 0;
        responseDiv.dispatchEvent('touchstart');
        responseDiv.dispatchEvent('scroll');
        const scrollCallCountBeforeLateResize = responseDiv.scrollToCalls.length;

        const changedEntries = stableEntries.map(entry => ({
            target: entry.target,
            contentRect: { ...entry.contentRect, width: 140, right: 140 },
        })) as unknown as ResizeObserverEntry[];
        mermaidResizeCallbacks.forEach(callback => callback(changedEntries, {} as ResizeObserver));
        expect(animationFrames.length).toBeGreaterThan(0);
        runAnimationFrames();
        expect(responseDiv.scrollToCalls.slice(scrollCallCountBeforeLateResize)).toEqual([]);

        const mermaidMutationCallbacks = mutationCallbacks.filter(callback =>
            (mutationObserverTargets.get(callback) ?? []).includes(attachedBuffer));
        expect(mermaidMutationCallbacks).toHaveLength(1);
        const lateDiagram = attachedBuffer.createDiv({ cls: 'block-language-mermaid' });
        mermaidMutationCallbacks.forEach(callback => callback([{
            type: 'childList',
            target: attachedBuffer,
            addedNodes: [lateDiagram],
            removedNodes: [],
        } as unknown as MutationRecord], {} as MutationObserver));
        expect(animationFrames).toHaveLength(1);
        runAnimationFrames();
        expect(getElementsByClass(containerEl, 'pa-chat-mermaid-shell')).toHaveLength(1);
        expect(getButtonsByClass(containerEl, 'pa-chat-mermaid-open-button')).toHaveLength(1);
        expect(responseDiv.scrollToCalls.slice(scrollCallCountBeforeLateResize)).toEqual([]);
    });

    it('B-180 keeps the restored tail Mermaid size observer active after enhancement', async () => {
        const mutationCallbacks: MutationCallback[] = [];
        const resizeCallbacks: ResizeObserverCallback[] = [];
        const mutationObserverTargets = new Map<MutationCallback, MockElement[]>();
        const resizeObserverTargets = new Map<ResizeObserverCallback, MockElement[]>();
        class MockMutationObserver {
            readonly observe: jest.Mock<(target: MockElement) => void>;
            readonly disconnect = jest.fn();

            constructor(callback: MutationCallback) {
                this.observe = jest.fn((target: MockElement) => {
                    const targets = mutationObserverTargets.get(callback) ?? [];
                    targets.push(target);
                    mutationObserverTargets.set(callback, targets);
                });
                mutationCallbacks.push(callback);
                mutationObserverTargets.set(callback, []);
            }
        }
        class MockResizeObserver {
            readonly observe: jest.Mock<(target: MockElement) => void>;
            readonly disconnect = jest.fn();

            constructor(callback: ResizeObserverCallback) {
                this.observe = jest.fn((target: MockElement) => {
                    const targets = resizeObserverTargets.get(callback) ?? [];
                    targets.push(target);
                    resizeObserverTargets.set(callback, targets);
                });
                resizeCallbacks.push(callback);
                resizeObserverTargets.set(callback, []);
            }
        }
        Object.defineProperty(globalThis, 'document', {
            configurable: true,
            value: withMockDomHelpers({
                createElement: (tagName: string) => new MockElement(tagName),
            }),
        });
        Object.defineProperty(globalThis, 'MutationObserver', { configurable: true, value: MockMutationObserver });
        Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: MockResizeObserver });
        const nativeRender = MarkdownRenderer.render as unknown as jest.Mock<
            (app: unknown, markdown: string, el: MockElement) => void | Promise<void>
        >;
        nativeRender.mockImplementation((_app, markdown, el) => {
            el.setText(markdown);
        });

        const { manager, messages } = createRestoredConversationFixture(2, 'B-180 restored mermaid');
        const mermaid = '```mermaid\ngraph TD\nA --> B\n```';
        messages[1].content = mermaid;
        messages[3].content = mermaid;
        const { view, containerEl } = createView({ chatHistoryManager: manager });
        await view.onOpen();
        await flushPromises();
        await flushPromises();
        runAnimationFrames(true);

        const assistants = getElementsByClass(containerEl, 'assistant');
        expect(assistants).toHaveLength(2);
        const mermaidTargets = (nativeRender.mock.calls as Array<[unknown, string, MockElement]>)
            .filter(([, markdown]) => markdown.includes('```mermaid'))
            .map(([, , target]) => target);
        expect(mermaidTargets).toHaveLength(2);
        const tailContent = getElementByClass(assistants[1], 'message-content');
        const tailBuffer = mermaidTargets[1];
        expect(tailBuffer.parentElement).toBe(tailContent);
        const observerFor = (message: MockElement) => resizeCallbacks.filter(callback => {
            const targets = resizeObserverTargets.get(callback) ?? [];
            return targets.includes(message) && targets.includes(getElementByClass(message, 'message-content'));
        });
        expect(observerFor(assistants[0])).toHaveLength(0);
        expect(observerFor(assistants[1])).toHaveLength(1);

        const enhancementCallbacks = mutationCallbacks.filter(callback =>
            (mutationObserverTargets.get(callback) ?? []).includes(tailBuffer));
        expect(enhancementCallbacks).toHaveLength(1);
        const tailBridge = [...(view as unknown as { markdownBridges: Set<NativeMarkdownBridge> }).markdownBridges].at(-1)!;
        const rendersBeforePause = nativeRender.mock.calls.length;
        tailBridge.setDisplayPaused('view', true);
        const diagram = tailBuffer.createDiv({ cls: 'block-language-mermaid' });
        enhancementCallbacks.forEach(callback => callback([{
            type: 'childList',
            target: tailBuffer,
            addedNodes: [diagram],
            removedNodes: [],
        } as unknown as MutationRecord], {} as MutationObserver));
        runAnimationFrames();
        expect(getElementsByClass(containerEl, 'pa-chat-mermaid-shell')).toHaveLength(0);
        tailBridge.setDisplayPaused('view', false);
        expect(nativeRender.mock.calls).toHaveLength(rendersBeforePause);
        expect(tailBuffer.parentElement).toBe(tailContent);
        runAnimationFrames();
        expect(getElementsByClass(containerEl, 'pa-chat-mermaid-shell')).toHaveLength(1);

        const responseDiv = getResponseDiv(view);
        responseDiv.scrollHeight = 1200;
        responseDiv.clientHeight = 320;
        responseDiv.scrollTop = 0;
        responseDiv.dispatchEvent('touchstart');
        responseDiv.dispatchEvent('scroll');
        const scrollCallCount = responseDiv.scrollToCalls.length;
        const tailObserver = observerFor(assistants[1]).at(-1)!;
        tailObserver([assistants[1], tailContent].map(target => ({
            target,
            contentRect: { x: 0, y: 0, top: 0, left: 0, right: 140, bottom: 60, width: 140, height: 60, toJSON: () => ({}) },
        })) as unknown as ResizeObserverEntry[], {} as ResizeObserver);
        expect(animationFrames.length).toBeGreaterThan(0);
        runAnimationFrames();
        expect(responseDiv.scrollToCalls.slice(scrollCallCount)).toEqual([]);
    });

    it('waits for all Mermaid candidates before binding multiple preview sources', async () => {
        Object.defineProperty(globalThis, 'document', {
            configurable: true,
            value: withMockDomHelpers({
                createElement: (tagName: string) => new MockElement(tagName),
            }),
        });
        (MarkdownRenderer.render as unknown as jest.Mock<(app: unknown, markdown: string, el: MockElement) => void | Promise<void>>).mockImplementation((_app: unknown, markdown: string, el: MockElement) => {
            el.setText(markdown);
            if (markdown.includes('```mermaid')) {
                el.createDiv({ cls: 'block-language-mermaid' });
            }
        });
        const { view, containerEl } = createView();
        await view.onOpen();

        const response = [
            '```mermaid',
            'graph TD',
            'A --> B',
            '```',
            '',
            '```mermaid',
            'graph TD',
            'B --> C',
            '```',
        ].join('\n');
        getTextArea(containerEl).value = 'draw two graphs';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();

        streamCalls[0].onChunk(response);
        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();

        expect(getButtonsByClass(containerEl, 'pa-chat-mermaid-open-button')).toHaveLength(0);
        runAnimationFrames();
        runAnimationFrames();
        await flushPromises();
        expect(getButtonsByClass(containerEl, 'pa-chat-mermaid-open-button')).toHaveLength(0);
        expect(view.chatHistory.map(({ hostProvenance: _provenance, runSourceSelection: _selection, inputLineage: _lineage, ...message }) => message)).toEqual([
            { role: 'user', content: 'draw two graphs' },
            { role: 'assistant', content: response },
        ]);
    });

    it('does not rerender completed non-Mermaid answers after streaming', async () => {
        const renderedMarkdown: string[] = [];
        (MarkdownRenderer.render as unknown as jest.Mock<(app: unknown, markdown: string, el: MockElement) => void | Promise<void>>).mockImplementation((_app: unknown, markdown: string, el: MockElement) => {
            renderedMarkdown.push(markdown);
            el.setText(markdown);
        });
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'plain answer prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].onChunk('plain answer');
        await flushPromises();
        await flushPromises();
        runAnimationFrames();
        await flushPromises();
        expect(allText(containerEl)).toContain('plain answer');
        const renderCountAfterChunk = renderedMarkdown.length;

        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();

        expect(renderedMarkdown).toHaveLength(renderCountAfterChunk);
        expect(view.chatHistory.map(({ hostProvenance: _provenance, runSourceSelection: _selection, inputLineage: _lineage, ...message }) => message)).toEqual([
            { role: 'user', content: 'plain answer prompt' },
            { role: 'assistant', content: 'plain answer' },
        ]);
    });

    it('falls back to Mermaid source when final Mermaid rendering throws synchronously', async () => {
        const renderedMarkdown: Array<{ markdown: string; sourcePath: string | undefined }> = [];
        (MarkdownRenderer.render as unknown as jest.Mock<(app: unknown, markdown: string, el: MockElement, sourcePath?: string) => void | Promise<void>>).mockImplementation((_app: unknown, markdown: string, el: MockElement, sourcePath?: string) => {
            renderedMarkdown.push({ markdown, sourcePath });
            if (markdown.includes('```mermaid')) {
                throw new Error('Mermaid render failed');
            }
            el.setText(markdown);
        });
        const { view, containerEl, app } = createView({ withMarkdownLeaf: true });
        await view.onOpen();

        const content = '```mermaid\ngraph TD\nA --> B\n```';
        getTextArea(containerEl).value = 'broken graph';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        app.workspace.getActiveFile.mockReturnValue({ path: '0.unsorted/Cat.md', basename: 'Cat', extension: 'md' });
        streamCalls[0].onChunk(content);
        await flushPromises();
        await flushPromises();

        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();

        expect(renderedMarkdown.some(({ markdown }) => markdown.includes('```mermaid'))).toBe(true);
        expect(renderedMarkdown[renderedMarkdown.length - 1].markdown).toContain('```text');
        expect(renderedMarkdown[renderedMarkdown.length - 1].sourcePath).toBe('0.unsorted/Dog.md');
        expect(allText(containerEl)).toContain('Mermaid diagram could not be rendered; showing source.');
        expect(view.chatHistory.map(({ hostProvenance: _provenance, runSourceSelection: _selection, inputLineage: _lineage, ...message }) => message)).toEqual([
            { role: 'user', content: 'broken graph' },
            { role: 'assistant', content },
        ]);
    });

    it('shows and stops the Thinking loader for terminal turns', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'cancel during thinking';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].options.onStatus?.({ type: 'thinking' } as ChatAgentStatus);

        const thinkingRole = getElementByClass(containerEl, 'thinking-status-role');
        const thinkingLoader = getElementByClass(thinkingRole, 'pa-chat-role-loader-thinking');
        expect(thinkingRole.children[0]).toBe(thinkingLoader);
        const quantum = getElementByClass(thinkingLoader, 'pa-loader-quantum');
        expect(getElementsByClass(quantum, 'pa-loader-particle')).toHaveLength(13);
        expect(walk(containerEl, (el) => el.tagName === 'l-quantum')).toBeNull();
        const responseDiv = getResponseDiv(view);
        const thinkingStatus = getElementByClass(responseDiv, 'thinking-status');
        const assistantMessage = getElementByClass(responseDiv, 'assistant');
        expect(responseDiv.children.indexOf(thinkingStatus)).toBeLessThan(responseDiv.children.indexOf(assistantMessage));

        getButtonByClass(containerEl, 'cancel-button').click();
        streamCalls[0].options.onTurnMetadata?.({
            hasMemoryContent: true,
            allowedMemorySourcePaths: ['memory/cancelled.md'],
            contextUsed: [{
                category: 'memory',
                label: 'Selected Memory',
                detail: 'late cancelled metadata',
                sources: [{ path: 'memory/cancelled.md' }],
                citationEligible: true,
            }],
        });
        streamCalls[0].reject(new DOMException('Aborted', 'AbortError'));
        await flushPromises();
        await flushPromises();

        expect(allText(containerEl)).toContain('Generation cancelled');
        expect(allText(containerEl)).not.toContain('late cancelled metadata');
        expect(allText(containerEl)).not.toContain('Selected Memory');
        expect(getElementsByClass(containerEl, 'assistant')).toHaveLength(0);
        expect(getElementsByClass(containerEl, 'pa-chat-role-loader-thinking')).toHaveLength(0);
    });

    it.each([false, true])('retains ordinary failed text and its status after reopen (canonical=%s)', async (canonical) => {
        const store = new MemoryChatHistoryStore();
        let releaseSave!: () => void;
        const saving = new Promise<void>((resolve) => { releaseSave = resolve; });
        const append = store.appendTurnAndUpdateConversation.bind(store);
        let appendCount = 0;
        const appendSpy = jest.spyOn(store, 'appendTurnAndUpdateConversation').mockImplementation(async (...args) => {
            appendCount += 1;
            if (appendCount === 2) await saving;
            return append(...args);
        });
        const manager = new ChatHistoryManager({ store, generateId: () => 'failed-ordinary' });
        const { view, containerEl } = createView({ chatHistoryManager: manager });
        await view.onOpen();
        getTextArea(containerEl).value = 'explain this topic';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        const call = streamCalls[0];
        if (canonical) {
            emitCanonical(call, canonicalEvent({ type: 'agent_start' }));
            emitCanonical(call, canonicalEvent({ type: 'turn_start' }));
            emitCanonical(call, canonicalEvent({ type: 'message_start', message: assistantMessage('ordinary-failure', []) }));
            emitCanonical(call, canonicalEvent({ type: 'message_update', messageId: 'ordinary-failure',
                update: { kind: 'text_delta', text: '  已收到的正文\n仍可阅读 🌊' } }));
        }
        call.onChunk('  已收到的正文\n仍可阅读 🌊');
        call.reject(new Error('network fixture failure'));
        for (let i = 0; i < 8; i++) await flushPromises();
        expect(appendSpy).toHaveBeenCalledTimes(2);
        // The stream has failed, but finalization is still awaiting persistence.
        // Both callback paths must already be closed during this window.
        call.onChunk('late stale replacement');
        if (canonical) emitCanonical(call, canonicalEvent({ type: 'message_update', messageId: 'ordinary-failure',
            update: { kind: 'text_delta', text: 'late canonical replacement' } }));
        for (let i = 0; i < 3; i++) await flushPromises();
        const settlementText = allText(containerEl);
        releaseSave();
        for (let i = 0; i < 8; i++) await flushPromises();
        expect(settlementText).not.toContain('late stale replacement');
        expect(settlementText).not.toContain('late canonical replacement');

        expect(view.chatHistory[1]).toMatchObject({
            role: 'assistant', content: '  已收到的正文\n仍可阅读 🌊', shareCardEligible: false,
            runtimeWarnings: [expect.objectContaining({ type: 'partial_output_error' })],
        });
        expect(getElementsByClass(containerEl, 'assistant')).toHaveLength(1);
        expect(view.result).toBe('');
        expect(getButtonsByText(containerEl, 'Add to Editor')).toHaveLength(0);
        if (canonical) expect(view.chatHistory[1].canonicalTurn?.status).toBe('error');
        call.onChunk('late stale replacement');
        await flushPromises();
        expect(view.chatHistory[1].content).toBe('  已收到的正文\n仍可阅读 🌊');
        expect(allText(containerEl)).not.toContain('late stale replacement');
        await view.onClose();
        const restored = createView({ chatHistoryManager: manager });
        await restored.view.onOpen();
        for (let i = 0; i < 8; i++) await flushPromises();
        expect(restored.view.chatHistory[1].content).toBe('  已收到的正文\n仍可阅读 🌊');
        expect(restored.view.chatHistory[1].runtimeWarnings).toContainEqual(expect.objectContaining({ type: 'partial_output_error' }));
        if (canonical) expect(restored.view.chatHistory[1].canonicalTurn?.status).toBe('error');
        expect(restored.view.result).toBe('');
        expect(getButtonsByText(restored.containerEl, 'Add to Editor')).toHaveLength(0);
        await restored.view.onClose();
    });

    it('preserves interrupted actions after a typed partial error resolves and reopens', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'typed-partial' });
        const { view, containerEl } = createView({ chatHistoryManager: manager });
        await view.onOpen();
        getTextArea(containerEl).value = 'explain the topic';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        const call = streamCalls[0];
        call.onChunk('Readable partial answer');
        call.options.onEvent?.({ version: 1, turnId: 'legacy-partial', seq: 1, timestamp: 1,
            kind: 'partial-output-error', category: 'provider' });
        call.resolve();
        for (let i = 0; i < 8; i++) await flushPromises();
        expect(view.result).toBe('');
        expect(getButtonsByText(containerEl, 'Add to Editor')).toHaveLength(0);
        await view.onClose();
        const restored = createView({ chatHistoryManager: manager });
        await restored.view.onOpen();
        for (let i = 0; i < 8; i++) await flushPromises();
        expect(restored.view.chatHistory[1]).toMatchObject({ content: 'Readable partial answer', shareCardEligible: false,
            runtimeWarnings: [expect.objectContaining({ type: 'partial_output_error' })] });
        expect((await manager.getTurns('typed-partial'))[0]?.executionSummary?.steps).toEqual(expect.arrayContaining([
            expect.objectContaining({ kind: 'preparation', status: 'unknown' }),
        ]));
        expect(restored.view.result).toBe('');
        expect(getButtonsByText(restored.containerEl, 'Add to Editor')).toHaveLength(0);
        await restored.view.onClose();
    });

    it.each([false, true])('finishes recovery after a pending markdown render (user cancel=%s)', async (cancelled) => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'pending-render-error' });
        let releaseRender!: () => void;
        const pendingRender = new Promise<void>((resolve) => { releaseRender = resolve; });
        const renderedText = 'Body already received';
        let heldRender = false;
        (MarkdownRenderer.render as unknown as jest.Mock<(app: unknown, markdown: string, el: MockElement) => void | Promise<void>>)
            .mockImplementation(async (_app, markdown, el) => {
                if (markdown === renderedText && !heldRender) {
                    heldRender = true;
                    await pendingRender;
                }
                el.setText(markdown);
            });
        const { view, containerEl } = createView({ chatHistoryManager: manager });
        await view.onOpen();
        getTextArea(containerEl).value = 'explain this';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        const call = streamCalls[0];
        call.onChunk(renderedText);
        runAnimationFrames();
        await flushPromises();
        expect(heldRender).toBe(true);
        if (cancelled) getButtonByClass(containerEl, 'cancel-button').click();
        call.reject(cancelled ? new DOMException('Aborted', 'AbortError') : new Error('failed during render'));
        await flushPromises();
        call.onChunk('unaccepted replacement');
        releaseRender();
        for (let i = 0; i < 8; i++) await flushPromises();
        expect(view.chatHistory[1]).toMatchObject({ content: renderedText, shareCardEligible: false });
        expect(view.chatHistory[1].runtimeWarnings).toContainEqual(expect.objectContaining({
            type: cancelled ? 'user_abort' : 'partial_output_error',
        }));
        expect((await store.getTurns('pending-render-error'))[0].assistant.content).toBe(renderedText);
        expect(allText(containerEl)).toContain(renderedText);
        expect(allText(containerEl)).not.toContain('unaccepted replacement');
        await view.onClose();
    });

    it.each(['source_unavailable', 'request_changed', 'provider_failed'] as const)('keeps image invalidation distinct from transport failure: %s', async (code) => {
        const { view, containerEl } = createView();
        await view.onOpen();
        getTextArea(containerEl).value = 'describe the scene';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].onChunk('received description');
        streamCalls[0].reject(new ChatImageRequestError(code));
        for (let i = 0; i < 8; i++) await flushPromises();
        if (code === 'provider_failed') {
            expect(view.chatHistory[1].content).toBe('received description');
            expect(view.chatHistory[1].shareCardEligible).toBe(false);
        } else {
            expect(view.chatHistory).toEqual([]);
            expect(getElementsByClass(containerEl, 'assistant')).toHaveLength(0);
        }
        await view.onClose();
    });

    it('keeps cancelled partial text and releases its markdown render owners on close', async () => {
        const unloadSpy = jest.spyOn(Component.prototype, 'unload');
        try {
            const { view, containerEl, plugin } = createView();
            const target = getChatNotificationTarget(plugin);
            await view.onOpen();

            getTextArea(containerEl).value = 'cancel after partial render';
            void getButtonByText(containerEl, 'Ask').click();
            await flushPromises();

            streamCalls[0].onChunk('partial **answer**');
            await flushPromises();
            await flushPromises();
            expect(getElementsByClass(containerEl, 'assistant')).toHaveLength(1);
            expect((view as any).markdownRenderOwners.size).toBeGreaterThanOrEqual(2); // eslint-disable-line @typescript-eslint/no-explicit-any

            getButtonByClass(containerEl, 'cancel-button').click();
            streamCalls[0].reject(new DOMException('Aborted', 'AbortError'));
            for (let i = 0; i < 8; i++) await flushPromises();

            expect(getElementsByClass(containerEl, 'assistant')).toHaveLength(1);
            expect(view.chatHistory[1].content).toBe('partial **answer**');
            expect(view.chatHistory[1].shareCardEligible).toBe(false);
            expect(allText(containerEl)).toContain('Generation cancelled');
            await view.onClose();
            expect((view as any).markdownRenderOwners.size).toBe(0); // eslint-disable-line @typescript-eslint/no-explicit-any
            expect(unloadSpy).toHaveBeenCalled();
        } finally {
            unloadSpy.mockRestore();
        }
    });

    it('keeps successful Thinking status as a completed timeline summary', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'status prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].options.onStatus?.({ type: 'thinking' } as ChatAgentStatus);
        streamCalls[0].onChunk('status answer');
        await flushPromises();
        await flushPromises();

        const responseDiv = getResponseDiv(view);
        const userMessage = getElementByClass(responseDiv, 'user');
        const assistantMessage = getElementByClass(responseDiv, 'assistant');
        expect(getElementsByClass(responseDiv, 'thinking-status')).toHaveLength(1);
        expect(allText(responseDiv)).toContain('Deciding what context to use...');

        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();

        expect(getElementByClass(responseDiv, 'user')).toBe(userMessage);
        expect(getElementByClass(responseDiv, 'assistant')).toBe(assistantMessage);
        expect(getElementsByClass(responseDiv, 'thinking-status')).toHaveLength(1);
        expect(getElementByClass(responseDiv, 'thinking-status-summary').textContent).toBe('Thinking complete');
        expect(allText(responseDiv)).toContain('Context selection · Completed');
        expect(getElementsByClass(responseDiv, 'pa-chat-role-loader-thinking')).toHaveLength(0);
        expect(view.chatHistory.map(({ hostProvenance: _provenance, runSourceSelection: _selection, inputLineage: _lineage, ...message }) => message)).toEqual([
            { role: 'user', content: 'status prompt' },
            { role: 'assistant', content: 'status answer' },
        ]);
    });

    it('keeps canonical tool identity, reasoning, and user folding stable across updates', async () => {
        Object.assign(globalThis.window, {
            i18next: { language: 'en-US' },
            navigator: { languages: ['zh-CN', 'en-US'] },
        });
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'use two parallel tools';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        const call = streamCalls[0];
        const responseDiv = getResponseDiv(view);
        emitCanonical(call, canonicalEvent({ type: 'agent_start', scope: 'run', turnId: '__run__' }));
        emitCanonical(call, canonicalEvent({ type: 'turn_start', turnId: 'turn_1', scope: 'turn' }));
        const assistant = assistantMessage('assistant_tools', []);
        emitCanonical(call, canonicalEvent({ type: 'message_start', turnId: 'turn_1', scope: 'turn', message: assistant }));
        assistant.content.push({ type: 'thinking', text: '供应商 reasoning 原文保持不翻译。' });
        emitCanonical(call, canonicalEvent({
            type: 'message_update',
            turnId: 'turn_1',
            scope: 'turn',
            messageId: assistant.id,
            update: { kind: 'thinking_delta', text: '供应商 reasoning 原文保持不翻译。' },
        }));
        for (const toolCallId of ['call_same_1', 'call_same_2']) {
            emitCanonical(call, canonicalEvent({
                type: 'message_update',
                turnId: 'turn_1',
                scope: 'turn',
                messageId: assistant.id,
                update: { kind: 'toolcall_start', toolCallId, name: 'search_memory', index: Number(toolCallId.at(-1)) - 1 },
            }));
            emitCanonical(call, canonicalEvent({
                type: 'tool_execution_start',
                turnId: 'turn_1',
                scope: 'turn',
                toolCallId,
                toolName: 'search_memory',
            }));
        }

        const activityItems = getElementsByClass(responseDiv, 'thinking-activity-tool');
        expect(activityItems).toHaveLength(2);
        const firstActivity = activityItems[0];
        const toggle = getElementByClass(responseDiv, 'thinking-status-toggle');
        expect(getElementByClass(responseDiv, 'thinking-status-summary').textContent).toBe('Searching Memory...');
        const reasoningSection = getElementByClass(responseDiv, 'thinking-status-reasoning');
        expect(getElementByClass(reasoningSection, 'thinking-status-section-title').textContent).toBe('Reasoning');
        expect(getElementByClass(responseDiv, 'thinking-reasoning-toggle').getAttribute('aria-label')).toBe('Show Reasoning');
        expect(toggle.getAttribute('aria-label')).toBe('Show thinking details');
        toggle.focus();
        toggle.click();
        expect(toggle.getAttribute('aria-label')).toBe('Hide thinking details');
        responseDiv.scrollTop = 80;
        const scrollCallsBeforeCompletion = responseDiv.scrollToCalls.length;

        emitCanonical(call, canonicalEvent({
            type: 'tool_execution_end',
            turnId: 'turn_1',
            scope: 'turn',
            toolCallId: 'call_same_2',
            toolName: 'search_memory',
            outcome: 'success',
        }));
        emitCanonical(call, canonicalEvent({
            type: 'tool_execution_end',
            turnId: 'turn_1',
            scope: 'turn',
            toolCallId: 'call_same_1',
            toolName: 'search_memory',
            outcome: 'reused_result',
        }));
        emitCanonical(call, canonicalEvent({
            type: 'tool_execution_end',
            turnId: 'turn_1',
            scope: 'turn',
            toolCallId: 'call_same_1',
            toolName: 'search_memory',
            outcome: 'reused_result',
        }));
        emitCanonical(call, canonicalEvent({ type: 'turn_start', turnId: 'turn_2', scope: 'turn' }));
        emitCanonical(call, canonicalEvent({
            type: 'tool_execution_start',
            turnId: 'turn_2',
            scope: 'turn',
            toolCallId: 'call_next_turn',
            toolName: 'search_memory',
        }));

        const updatedItems = getElementsByClass(responseDiv, 'thinking-activity-tool');
        expect(updatedItems).toHaveLength(3);
        expect(updatedItems[0]).toBe(firstActivity);
        expect(allText(updatedItems[0])).toContain('Reused existing result');
        expect(allText(updatedItems[1])).toContain('Memory complete');
        expect(toggle.getAttribute('aria-expanded')).toBe('true');
        expect((globalThis.document as unknown as { activeElement?: MockElement }).activeElement).toBe(toggle);

        const reasoningToggle = getElementByClass(responseDiv, 'thinking-reasoning-toggle');
        expect(getElementByClass(responseDiv, 'thinking-status-reasoning-content').hidden).toBe(true);
        expect(reasoningToggle.getAttribute('aria-label')).toBe('Show Reasoning');
        reasoningToggle.click();
        expect(reasoningToggle.getAttribute('aria-label')).toBe('Hide Reasoning');
        expect(allText(getElementByClass(responseDiv, 'thinking-status-reasoning-content'))).toContain('供应商 reasoning 原文保持不翻译。');

        emitCanonical(call, canonicalEvent({
            type: 'message_end',
            turnId: 'turn_2',
            scope: 'turn',
            message: assistantMessage('assistant_final', [{ type: 'text', text: 'Final answer.' }]),
        }));
        emitCanonical(call, canonicalEvent({ type: 'agent_end', scope: 'run', turnId: '__run__', status: 'completed' }));
        call.resolve();
        await flushPromises();
        await flushPromises();

        expect(toggle.getAttribute('aria-expanded')).toBe('true');
        expect(allText(responseDiv)).toContain('供应商 reasoning 原文保持不翻译。');
        expect(getElementsByClass(responseDiv, 'pa-chat-role-loader-thinking')).toHaveLength(0);
        expect(responseDiv.scrollTop).toBe(80);
        expect(responseDiv.scrollToCalls.length).toBe(scrollCallsBeforeCompletion);
    });

    it('times Chat delivery from acceptance and freezes the reliable terminal value', async () => {
        jest.useFakeTimers({ doNotFake: ['setImmediate'] });
        jest.setSystemTime(1_000_000);
        Object.assign(globalThis.window, {
            i18next: { language: 'zh-CN' },
            navigator: { languages: ['en-US', 'zh-CN'] },
        });
        try {
            const store = new MemoryChatHistoryStore();
            const manager = new ChatHistoryManager({ store, generateId: () => 'elapsed-conversation' });
            const updateElapsed = jest.spyOn(manager, 'updateExecutionElapsedMs');
            const revise = jest.spyOn(manager, 'reviseTurn');
            const { view, containerEl } = createView({ chatHistoryManager: manager });
            await flushPromises();
            await view.onOpen();
            getTextArea(containerEl).value = 'timer prompt';
            void getButtonByClass(containerEl, 'send-button-visible').click();
            await flushPromises();
            const responseDiv = getResponseDiv(view);
            expect(getElementByClass(responseDiv, 'thinking-status-toggle').getAttribute('aria-label')).toBe('显示思考详情');
            expect(allText(getElementByClass(responseDiv, 'thinking-status-elapsed'))).toBe('0 秒');

            jest.advanceTimersByTime(2_000);
            expect(allText(getElementByClass(responseDiv, 'thinking-status-elapsed'))).toBe('2 秒');
            const call = streamCalls[0];
            emitCanonical(call, canonicalEvent({ type: 'agent_start', scope: 'run', turnId: '__run__' }));
            expect(allText(getElementByClass(responseDiv, 'thinking-status-elapsed'))).toBe('2 秒');

            jest.advanceTimersByTime(1_000);
            emitCanonical(call, canonicalEvent({ type: 'turn_start', turnId: 'turn_final', scope: 'turn' }));
            emitCanonical(call, canonicalEvent({
                type: 'message_start',
                turnId: 'turn_final',
                scope: 'turn',
                message: assistantMessage('assistant_final', []),
            }));
            emitCanonical(call, canonicalEvent({
                type: 'message_update',
                turnId: 'turn_final',
                scope: 'turn',
                messageId: 'assistant_final',
                update: { kind: 'text_delta', text: 'delivered answer' },
            }));
            emitCanonical(call, canonicalEvent({
                type: 'message_end',
                turnId: 'turn_final',
                scope: 'turn',
                message: assistantMessage('assistant_final', [{ type: 'text', text: 'delivered answer' }]),
            }));
            emitCanonical(call, canonicalEvent({
                type: 'turn_end',
                turnId: 'turn_final',
                scope: 'turn',
                status: 'completed',
            }));
            emitCanonical(call, canonicalEvent({ type: 'agent_end', scope: 'run', turnId: '__run__', status: 'completed' }));
            expect(getElementsByClass(responseDiv, 'pa-chat-role-loader-thinking')).toHaveLength(1);
            expect(allText(getElementByClass(responseDiv, 'thinking-status-elapsed'))).toBe('3 秒');

            call.resolve();
            await flushPromises();
            await flushPromises();
            expect(allText(getElementByClass(responseDiv, 'thinking-status-elapsed'))).toBe('3 秒');
            expect(getElementsByClass(responseDiv, 'pa-chat-role-loader-thinking')).toHaveLength(0);
            expect(allText(getElementByClass(responseDiv, 'thinking-status-summary'))).toBe('思考完成');
            expect(updateElapsed).toHaveBeenCalledWith(expect.objectContaining({
                conversationId: 'elapsed-conversation', turnIndex: 0,
            }), 3000);
            expect(revise).not.toHaveBeenCalled();
            expect((await manager.getTurns('elapsed-conversation'))[0]?.executionSummary?.elapsedMs).toBe(3000);

            jest.advanceTimersByTime(3_000);
            emitCanonical(call, canonicalEvent({
                type: 'tool_execution_start',
                turnId: 'turn_late',
                scope: 'turn',
                toolCallId: 'call_late',
                toolName: 'search_memory',
            }));
            expect(allText(getElementByClass(responseDiv, 'thinking-status-elapsed'))).toBe('3 秒');
            expect(allText(getElementByClass(responseDiv, 'assistant'))).toContain('delivered answer');
            expect(allText(responseDiv)).not.toContain('call_late');
            await view.onClose();
            const restored = createView({ chatHistoryManager: manager });
            await restored.view.onOpen();
            for (let index = 0; index < 6; index++) await flushPromises();
            expect(allText(getElementByClass(getResponseDiv(restored.view), 'thinking-status-elapsed'))).toBe('3 秒');
            await restored.view.onClose();
        } finally {
            jest.useRealTimers();
        }
    });

    it('owns the visible preparation timer and terminal cleanup before the stream starts', async () => {
        const { view, containerEl, plugin } = createView();
        await view.onOpen();
        let releaseReceipts: (() => void) | undefined;
        const mutablePlugin = plugin as unknown as { writingSave?: unknown };
        mutablePlugin.writingSave = {
            subscribeState: () => () => {},
            listReceipts: () => new Promise<void>(resolve => {
                releaseReceipts = resolve;
            }),
        };

        getTextArea(containerEl).value = 'preparation prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await Promise.resolve();
        await Promise.resolve();

        const responseDiv = getResponseDiv(view);
        expect(streamCalls).toHaveLength(0);
        expect(allText(getElementByClass(responseDiv, 'thinking-status-summary'))).toBe('Preparing this request');
        expect(allText(getElementByClass(responseDiv, 'thinking-status-elapsed'))).toBe('0s');
        expect(getElementsByClass(responseDiv, 'pa-chat-role-loader-thinking')).toHaveLength(1);
        expect(getButtonByClass(containerEl, 'cancel-button').disabled).toBe(false);

        getButtonByClass(containerEl, 'cancel-button').click();
        expect(typeof releaseReceipts).toBe('function');
        releaseReceipts?.();
        await flushPromises();
        await flushPromises();

        expect(streamCalls).toHaveLength(0);
        expect(view.abortController).toBeNull();
        expect(allText(responseDiv)).toContain('Generation cancelled');
        expect(allText(getElementByClass(responseDiv, 'thinking-status-elapsed'))).toBe('0s');
        expect(getElementsByClass(responseDiv, 'pa-chat-role-loader-thinking')).toHaveLength(0);
    });

    it('releases the active timer and rejects late stream output when Chat is cleared during a run', async () => {
        const setIntervalSpy = jest.spyOn(globalThis, 'setInterval');
        const clearIntervalSpy = jest.spyOn(globalThis, 'clearInterval');
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'clear while running';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        const responseDiv = getResponseDiv(view);
        const timerIndex = setIntervalSpy.mock.calls.findIndex(args => args[1] === 1000);
        expect(timerIndex).toBeGreaterThanOrEqual(0);
        const timerHandle = setIntervalSpy.mock.results[timerIndex]?.value;

        await getButtonByText(containerEl, 'Clear Chat').click();
        await flushPromises();
        await flushPromises();

        expect(view.abortController).toBeNull();
        expect(clearIntervalSpy).toHaveBeenCalledWith(timerHandle as NodeJS.Timeout);
        streamCalls[0].onChunk('late output after clear');
        streamCalls[0].options.onLifecycleEvent?.(canonicalEvent({
            type: 'tool_execution_start',
            turnId: 'turn_late_clear',
            scope: 'turn',
            toolCallId: 'call_late_clear',
            toolName: 'search_memory',
        }));
        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();

        expect(allText(responseDiv)).not.toContain('late output after clear');
        expect(allText(responseDiv)).not.toContain('call_late_clear');
        setIntervalSpy.mockRestore();
        clearIntervalSpy.mockRestore();
    });

    it('deletes a failed terminal turn from its original persisted turn slot', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'terminal-delete-conversation' });
        const { view, containerEl } = createView({ chatHistoryManager: manager });
        await view.onOpen();

        getTextArea(containerEl).value = 'fail before answering';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        runAnimationFrames(true);
        const responseDiv = getResponseDiv(view);
        responseDiv.scrollHeight = 1000;
        responseDiv.clientHeight = 300;
        responseDiv.scrollTop = 80;
        responseDiv.dispatchEvent('touchstart');
        responseDiv.dispatchEvent('scroll');
        const scrollCallsBeforeFailure = responseDiv.scrollToCalls.length;
        streamCalls[0].reject(new Error('provider failed'));
        for (let index = 0; index < 8; index++) await flushPromises();
        runAnimationFrames();

        expect(allText(containerEl)).toContain('The answer did not finish.');
        expect(responseDiv.scrollTop).toBe(80);
        expect(responseDiv.scrollToCalls).toHaveLength(scrollCallsBeforeFailure);
        const deleteButtons = getButtonsByClass(containerEl, 'delete-message-button');
        deleteButtons.at(-1)!.click();
        for (let index = 0; index < 6; index++) await flushPromises();
        expect(allText(containerEl)).not.toContain('The answer did not finish.');

        await view.onClose();
        const restored = createView({ chatHistoryManager: manager });
        await restored.view.onOpen();
        for (let index = 0; index < 6; index++) await flushPromises();
        expect(allText(restored.containerEl)).not.toContain('The answer did not finish.');
    });

    it('does not deliver terminal image deletion failure after switching conversations', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({
            store,
            generateId: () => 'terminal-image-delete-switch',
        });
        let task: ImageGenerationTask | undefined;
        let notifyTask: ((updated: ImageGenerationTask) => void) | undefined;
        let failForget!: () => void;
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        Object.assign(plugin, {
            confirmImageGenerationFirstUse: async () => true,
            imageGenerationService: {
                list: async (conversationId: string) => task?.conversationId === conversationId ? [task] : [],
                subscribe: (listener: (updated: ImageGenerationTask) => void) => {
                    notifyTask = listener;
                    return () => { notifyTask = undefined; };
                },
                submit: async (request: ImageGenerationSubmitInput) => {
                    task = {
                        schemaVersion: 1, taskId: 'terminal_delete_image_task', operationId: request.operationId,
                        conversationId: request.conversationId, stableMessageId: request.stableMessageId,
                        createdAt: '2026-09-18T00:00:00.000Z', updatedAt: '2026-09-18T00:00:00.000Z', revision: 1,
                        request: { userPrompt: request.userPrompt, submittedPrompt: request.submittedPrompt,
                            operation: request.operation, model: 'wan2.7-image', count: request.count, inputRefs: [] },
                        connection: { mode: 'inherit-chat', endpointIdentity: 'https://dashscope.aliyuncs.com',
                            credentialSlot: 'chat', revision: 0 },
                        state: 'running', outputs: [],
                    };
                    notifyTask?.(task);
                    return { taskId: task.taskId };
                },
                forget: () => new Promise<void>((_resolve, reject) => {
                    failForget = () => reject(new Error('forget failed'));
                }),
            },
        });
        await view.onOpen();
        view.prefillComposer('@CreateImage terminal deletion');
        getElementByClass(containerEl, 'send-button-visible').click();
        for (let index = 0; index < 5; index++) await flushPromises();
        await streamCalls[0].options.createImage!.submit({
            prompt: 'terminal deletion', operation: 'generate', count: 1, referenceImageRefs: [],
        });
        streamCalls[0].reject(new Error('provider failed'));
        for (let index = 0; index < 8; index++) await flushPromises();
        runAnimationFrames();

        getButtonsByClass(containerEl, 'delete-message-button').at(-1)!.click();
        await flushPromises();
        getButtonByClass(containerEl, 'pa-chat-more-button').click();
        getButtonByText(containerEl, 'New Chat').click();
        for (let index = 0; index < 10; index++) await flushPromises();
        expect(allText(containerEl)).toContain('Started a new chat');

        failForget();
        await flushPromises();
        expect(visibleChatNotificationByText(containerEl, 'Could not stop image task.')).toHaveLength(0);
    });

    it('keeps reasoning scoped to canonical messages and temporary fragments', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'reason across tool turns';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        const call = streamCalls[0];
        const responseDiv = getResponseDiv(view);
        emitCanonical(call, canonicalEvent({ type: 'agent_start', scope: 'run', turnId: '__run__' }));
        emitCanonical(call, canonicalEvent({ type: 'turn_start', turnId: 'turn_1', scope: 'turn' }));
        const first = assistantMessage('reasoning_message_1', []);
        emitCanonical(call, canonicalEvent({ type: 'message_start', turnId: 'turn_1', scope: 'turn', message: first }));
        first.content.push({ type: 'thinking', text: 'first complete reasoning.' });
        emitCanonical(call, canonicalEvent({
            type: 'message_update',
            turnId: 'turn_1',
            scope: 'turn',
            messageId: first.id,
            update: { kind: 'thinking_delta', text: 'first complete reasoning.' },
        }));
        emitCanonical(call, canonicalEvent({
            type: 'message_end',
            turnId: 'turn_1',
            scope: 'turn',
            message: assistantMessage('reasoning_message_1', [
                { type: 'thinking', text: 'first complete reasoning.' },
                { type: 'toolCall', id: 'call_reasoning', name: 'search_memory', input: {} },
            ]),
        }));
        emitCanonical(call, canonicalEvent({
            type: 'turn_end',
            turnId: 'turn_1',
            scope: 'turn',
            status: 'tool_results_ready',
        }));

        emitCanonical(call, canonicalEvent({ type: 'turn_start', turnId: 'turn_2', scope: 'turn' }));
        const second = assistantMessage('reasoning_message_2', []);
        emitCanonical(call, canonicalEvent({ type: 'message_start', turnId: 'turn_2', scope: 'turn', message: second }));
        emitCanonical(call, canonicalEvent({
            type: 'message_update',
            turnId: 'turn_2',
            scope: 'turn',
            messageId: second.id,
            update: { kind: 'thinking_delta', text: 'second temporary fragment.', partIndex: 1 },
        }));
        const reasoningMessages = getElementsByClass(responseDiv, 'thinking-status-reasoning-message');
        expect(reasoningMessages).toHaveLength(2);
        expect(allText(reasoningMessages[0])).toContain('first complete reasoning.');
        expect(allText(reasoningMessages[1])).toContain('second temporary fragment.');

        emitCanonical(call, canonicalEvent({
            type: 'message_end',
            turnId: 'turn_2',
            scope: 'turn',
            message: assistantMessage('reasoning_message_2', [
                { type: 'thinking', text: 'second complete reasoning.' },
                { type: 'text', text: 'Final reasoning answer.' },
            ]),
        }));
        emitCanonical(call, canonicalEvent({ type: 'agent_end', scope: 'run', turnId: '__run__', status: 'completed' }));
        call.resolve();
        await flushPromises();
        await flushPromises();

        const finalMessages = getElementsByClass(responseDiv, 'thinking-status-reasoning-message');
        expect(finalMessages).toHaveLength(2);
        expect(allText(finalMessages[0])).toContain('first complete reasoning.');
        expect(allText(finalMessages[1])).toContain('second complete reasoning.');
        expect(allText(finalMessages[1])).not.toContain('second temporary fragment.');
        expect(allText(getElementByClass(responseDiv, 'assistant'))).toContain('Final reasoning answer.');
    });

    it('updates Reasoning blocks in place across additions and removals', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'stream stable reasoning blocks';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        const call = streamCalls[0];
        const responseDiv = getResponseDiv(view);
        emitCanonical(call, canonicalEvent({ type: 'agent_start', scope: 'run', turnId: '__run__' }));
        emitCanonical(call, canonicalEvent({ type: 'turn_start', turnId: 'turn_1', scope: 'turn' }));
        const first = assistantMessage('reasoning_block_1', []);
        emitCanonical(call, canonicalEvent({ type: 'message_start', turnId: 'turn_1', scope: 'turn', message: first }));
        emitCanonical(call, canonicalEvent({
            type: 'message_update', turnId: 'turn_1', scope: 'turn', messageId: first.id,
            update: { kind: 'thinking_delta', text: 'first reasoning.' },
        }));
        emitCanonical(call, canonicalEvent({ type: 'turn_end', turnId: 'turn_1', scope: 'turn', status: 'tool_results_ready' }));
        emitCanonical(call, canonicalEvent({ type: 'turn_start', turnId: 'turn_2', scope: 'turn' }));
        const second = assistantMessage('reasoning_block_2', []);
        emitCanonical(call, canonicalEvent({ type: 'message_start', turnId: 'turn_2', scope: 'turn', message: second }));
        emitCanonical(call, canonicalEvent({
            type: 'message_update', turnId: 'turn_2', scope: 'turn', messageId: second.id,
            update: { kind: 'thinking_delta', text: 'second reasoning.' },
        }));

        const reasoningContent = getElementByClass(responseDiv, 'thinking-status-reasoning-content');
        reasoningContent.scrollTop = 37;
        let blocks = getElementsByClass(reasoningContent, 'thinking-status-reasoning-message');
        expect(blocks).toHaveLength(2);
        const firstBlock = blocks[0];
        const secondBlock = blocks[1];

        const insertBeforeSpy = jest.spyOn(reasoningContent, 'insertBefore');
        emitCanonical(call, canonicalEvent({
            type: 'message_update', turnId: 'turn_2', scope: 'turn', messageId: second.id,
            update: { kind: 'thinking_delta', text: ' appended.' },
        }));
        expect(insertBeforeSpy).not.toHaveBeenCalled();
        blocks = getElementsByClass(reasoningContent, 'thinking-status-reasoning-message');
        expect(blocks[0]).toBe(firstBlock);
        expect(blocks[1]).toBe(secondBlock);
        expect(allText(blocks[1])).toContain('second reasoning. appended.');
        expect(reasoningContent.scrollTop).toBe(37);

        emitCanonical(call, canonicalEvent({
            type: 'message_end', turnId: 'turn_2', scope: 'turn',
            message: assistantMessage('reasoning_block_2', []),
        }));
        emitCanonical(call, canonicalEvent({ type: 'turn_start', turnId: 'turn_3', scope: 'turn' }));
        const third = assistantMessage('reasoning_block_3', []);
        emitCanonical(call, canonicalEvent({ type: 'message_start', turnId: 'turn_3', scope: 'turn', message: third }));
        emitCanonical(call, canonicalEvent({
            type: 'message_update', turnId: 'turn_3', scope: 'turn', messageId: third.id,
            update: { kind: 'thinking_delta', text: 'third reasoning.' },
        }));

        blocks = getElementsByClass(reasoningContent, 'thinking-status-reasoning-message');
        expect(blocks).toHaveLength(2);
        expect(blocks[0]).toBe(firstBlock);
        expect(allText(blocks[0])).toContain('first reasoning.');
        expect(allText(blocks[1])).toContain('third reasoning.');
        expect(allText(reasoningContent)).not.toContain('second reasoning.');
        expect(reasoningContent.scrollTop).toBe(37);

        emitCanonical(call, canonicalEvent({
            type: 'message_end', turnId: 'turn_3', scope: 'turn',
            message: assistantMessage('reasoning_block_3', []),
        }));
        const remainingBlocks = getElementsByClass(reasoningContent, 'thinking-status-reasoning-message');
        expect(remainingBlocks).toHaveLength(1);
        expect(remainingBlocks[0]).toBe(firstBlock);

        call.resolve();
        await flushPromises();
        await flushPromises();
    });

    it('persists exact execution identities and guarded Debug references for history', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'execution-summary-conversation' });
        const expectCompletedActivities = (response: MockElement) => {
            const phases = getElementsByClass(response, 'thinking-activity-phase');
            expect(phases.length).toBeGreaterThan(0);
            expect(phases.every(phase => !phase.className.includes('activity-active'))).toBe(true);
            expect(phases.every(phase => allText(phase).includes('Completed'))).toBe(true);
            expect(phases.map(allText).join(' ')).not.toMatch(/Model is thinking|Deciding|Preparing this request/);
            const tools = getElementsByClass(response, 'thinking-activity-tool');
            expect(tools.find(tool => tool.dataset.activityKey === 'tool:runtime_real:turn_1:call_real')?.className)
                .toContain('activity-reused');
            expect(tools.find(tool => tool.dataset.activityKey === 'tool:runtime_real:turn_1:call_failed')?.className)
                .toContain('activity-failed');
        };
        const openAgentDebug = jest.fn<NonNullable<ChatHost['openAgentDebug']>>(async () => undefined);
        let invalidateDebug: ((change?: { invalidated?: boolean }) => void) | undefined;
        const traceEvent = (captureId: string, nodeId: string, messageId: string) => ({
            vaultKey: 'vault',
            captureId,
            seq: 1,
            segment: 0,
            nodeId,
            kind: 'llm',
            timestamp: 1,
            contentIds: [],
            messageId,
        });
        const readAgentDebugTrace = jest.fn<NonNullable<ChatHost['readAgentDebugTrace']>>(async captureId => ({
            events: [traceEvent(captureId, 'llm-message-1', 'message_1')],
            liveEvents: [traceEvent(captureId, 'llm-message-2', 'message_2')],
            through: 1,
            nextAfter: 1,
            hasMore: false,
            run: {
                vaultKey: 'vault',
                captureId,
                runtimeRunId: 'runtime_real',
                startedAt: 1,
                updatedAt: 1,
                expiresAt: Number.MAX_SAFE_INTEGER,
                status: 'completed' as const,
                collection: 'complete' as const,
                eventCount: 1,
                accountedBytes: 0,
                lastCommittedSeq: 1,
                hasGap: false,
            },
            availability: 'available' as const,
        }));
        const readAgentDebugContents = jest.fn<NonNullable<ChatHost['readAgentDebugContents']>>(async (captureId, nodeId) => [{
            vaultKey: 'vault',
            captureId,
            contentId: `${nodeId}:reasoning`,
            kind: 'reasoning' as const,
            text: nodeId === 'llm-message-1'
                ? 'First historical provider reasoning.'
                : 'Second historical provider reasoning.',
            redactions: [],
            lineage: { sourceRefs: [], claimIds: [], legacyRecordIds: [], conversationIds: [], possibleDomains: [], completeness: 'unknown' as const },
            generation: 1,
            domainGenerations: {},
            accountedBytes: 32,
        }]);
        const { view, containerEl, plugin } = createView({ chatHistoryManager: manager });
        Object.assign(plugin, {
            openAgentDebug,
            readAgentDebugTrace,
            readAgentDebugContents,
            subscribeAgentDebug: (listener: (change?: { invalidated?: boolean }) => void) => {
                invalidateDebug = listener;
                return () => undefined;
            },
        });
        await view.onOpen();

        getTextArea(containerEl).value = 'persist execution';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        const call = streamCalls[0];
        call.options.onDebugReference?.({ captureId: 'capture_real', nodeId: 'llm-message-1',
            turnId: 'turn_1', messageId: 'message_1' });
        call.options.onDebugReference?.({ captureId: 'capture_real', nodeId: 'llm-message-2',
            turnId: 'turn_2', messageId: 'message_2' });
        emitCanonical(call, canonicalEvent({ type: 'agent_start', runId: 'runtime_real', scope: 'run', turnId: '__run__' }));
        emitCanonical(call, canonicalEvent({ type: 'turn_start', runId: 'runtime_real', turnId: 'turn_1', scope: 'turn' }));
        emitCanonical(call, canonicalEvent({
            type: 'message_start', runId: 'runtime_real', turnId: 'turn_1', scope: 'turn',
            message: assistantMessage('message_1', []),
        }));
        emitCanonical(call, canonicalEvent({
            type: 'message_update', runId: 'runtime_real', turnId: 'turn_1', scope: 'turn',
            messageId: 'message_1', update: { kind: 'thinking_delta', text: 'First live reasoning.' },
        }));
        emitCanonical(call, canonicalEvent({
            type: 'message_end', runId: 'runtime_real', turnId: 'turn_1', scope: 'turn',
            message: assistantMessage('message_1', [
                { type: 'thinking', text: 'First live reasoning.' },
                { type: 'toolCall', id: 'call_real', name: 'search_memory', input: {} },
                { type: 'toolCall', id: 'call_failed', name: 'search_memory', input: {} },
            ]),
        }));
        emitCanonical(call, canonicalEvent({
            type: 'tool_execution_end', runId: 'runtime_real', turnId: 'turn_1', scope: 'turn',
            toolCallId: 'call_real', toolName: 'search_memory', outcome: 'reused_result',
        }));
        emitCanonical(call, canonicalEvent({
            type: 'tool_execution_end', runId: 'runtime_real', turnId: 'turn_1', scope: 'turn',
            toolCallId: 'call_failed', toolName: 'search_memory', outcome: 'recoverable_error',
        }));
        emitCanonical(call, canonicalEvent({ type: 'turn_start', runId: 'runtime_real', turnId: 'turn_2', scope: 'turn' }));
        emitCanonical(call, canonicalEvent({
            type: 'message_start', runId: 'runtime_real', turnId: 'turn_2', scope: 'turn',
            message: assistantMessage('message_2', []),
        }));
        emitCanonical(call, canonicalEvent({
            type: 'message_end', runId: 'runtime_real', turnId: 'turn_2', scope: 'turn',
            message: assistantMessage('message_2', [{ type: 'text', text: 'Final execution answer.' }]),
        }));
        emitCanonical(call, canonicalEvent({ type: 'agent_end', runId: 'runtime_real', scope: 'run', turnId: '__run__', status: 'completed' }));
        call.resolve();
        for (let index = 0; index < 8; index++) await flushPromises();
        expectCompletedActivities(getResponseDiv(view));
        await view.onClose();

        const restored = createView({ chatHistoryManager: manager });
        Object.assign(restored.plugin, {
            openAgentDebug,
            readAgentDebugTrace,
            readAgentDebugContents,
            subscribeAgentDebug: (listener: (change?: { invalidated?: boolean }) => void) => {
                invalidateDebug = listener;
                return () => undefined;
            },
        });
        await restored.view.onOpen();
        for (let index = 0; index < 8; index++) await flushPromises();
        const persistedSummary = (await manager.getTurns('execution-summary-conversation'))[0]
            ?.executionSummary;
        expect(typeof persistedSummary?.elapsedMs).toBe('number');
        const restoredResponse = getResponseDiv(restored.view);
        expectCompletedActivities(restoredResponse);
        const debugButtons = getElementsByClass(restoredResponse, 'thinking-status-debug-ref');
        expect(debugButtons).toHaveLength(4);
        expect(new Set(debugButtons.map(button => button.getAttribute('data-node-id')))).toEqual(new Set([
            'llm-message-1', 'llm-message-2', 'turn_1:tool:call_real', 'turn_1:tool:call_failed',
        ]));
        expect(debugButtons.map(allText)).toEqual([
            'Reasoning 1 · Open in Debug', 'Reasoning 2 · Open in Debug',
            'Memory 1 · Open in Debug', 'Memory 2 · Open in Debug',
        ]);

        const exactButton = debugButtons.find(button => button.getAttribute('data-node-id') === 'llm-message-2')!;
        exactButton.click();
        expect(openAgentDebug).toHaveBeenCalledWith(expect.objectContaining({
            captureId: 'capture_real',
            nodeId: 'llm-message-2',
        }));

        const reasoningMessages = getElementsByClass(restoredResponse, 'thinking-status-reasoning-message');
        expect(reasoningMessages).toHaveLength(2);
        expect(allText(reasoningMessages[0])).toContain('Reasoning 1');
        expect(allText(reasoningMessages[1])).toContain('Reasoning 2');
        getElementsByClass(reasoningMessages[0], 'thinking-status-reasoning-load')[0].click();
        getElementsByClass(reasoningMessages[1], 'thinking-status-reasoning-load')[0].click();
        for (let index = 0; index < 8; index++) await flushPromises();
        expect(readAgentDebugTrace).toHaveBeenCalledWith('capture_real', expect.anything());
        expect(readAgentDebugContents).toHaveBeenCalledWith('capture_real', 'llm-message-1');
        expect(readAgentDebugContents).toHaveBeenCalledWith('capture_real', 'llm-message-2');
        expect(allText(reasoningMessages[0])).toContain('First historical provider reasoning.');
        expect(allText(reasoningMessages[1])).toContain('Second historical provider reasoning.');

        invalidateDebug?.({ invalidated: true });
        readAgentDebugContents.mockResolvedValueOnce([]);
        getElementsByClass(reasoningMessages[1], 'thinking-status-reasoning-load')[0].click();
        for (let index = 0; index < 8; index++) await flushPromises();
        expect(allText(reasoningMessages[1])).toContain('Local details are unavailable');

        const originalContentsReader = readAgentDebugContents.getMockImplementation()!;
        let releaseLateContents!: () => void;
        const lateContents = new Promise<void>(resolve => { releaseLateContents = resolve; });
        readAgentDebugContents.mockImplementationOnce(async (...args) => {
            await lateContents;
            return originalContentsReader(...args);
        });
        const firstLoadButton = getElementsByClass(reasoningMessages[0], 'thinking-status-reasoning-load')[0];
        firstLoadButton.click();
        for (let index = 0; index < 8; index++) await flushPromises();
        expect(firstLoadButton.disabled).toBe(true);
        readAgentDebugTrace.mockResolvedValue({
            events: [], liveEvents: [], through: 0, nextAfter: 0, hasMore: false,
            run: null, availability: 'cleared' as const,
        });
        invalidateDebug?.({ invalidated: true });
        releaseLateContents();
        for (let index = 0; index < 8; index++) await flushPromises();
        const clearedMessages = getElementsByClass(restoredResponse, 'thinking-status-reasoning-message');
        expect(allText(clearedMessages[0])).not.toContain('First historical provider reasoning.');
        expect(allText(clearedMessages[1])).not.toContain('Second historical provider reasoning.');
        expect(firstLoadButton.disabled).toBe(false);
        expect(getElementsByClass(restoredResponse, 'thinking-activity-item').length).toBeGreaterThan(0);
        getElementsByClass(clearedMessages[0], 'thinking-status-reasoning-load')[0].click();
        for (let index = 0; index < 8; index++) await flushPromises();
        expect(allText(clearedMessages[0])).toContain('Local details are unavailable');
    });

    it('keeps the live turn and its domain card attached when Debug history is invalidated', async () => {
        let invalidateDebug: ((change?: { invalidated?: boolean }) => void) | undefined;
        const { view, containerEl, plugin } = createView();
        Object.assign(plugin, {
            subscribeAgentDebug: (listener: (change?: { invalidated?: boolean }) => void) => {
                invalidateDebug = listener;
                return () => undefined;
            },
        });
        await view.onOpen();

        getTextArea(containerEl).value = 'keep live execution';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        const responseDiv = getResponseDiv(view);
        const assistant = getElementByClass(responseDiv, 'assistant');
        const domainCard = assistant.createDiv({ cls: 'pa-test-domain-card', text: 'domain effect pending' });

        invalidateDebug?.({ invalidated: true });
        await flushPromises();

        expect(getElementsByClass(responseDiv, 'thinking-status')).toHaveLength(1);
        expect(getElementByClass(responseDiv, 'assistant')).toBe(assistant);
        expect(domainCard.parentElement).toBe(assistant);

        const call = streamCalls[0];
        emitCanonical(call, canonicalEvent({ type: 'agent_start', scope: 'run', turnId: '__run__' }));
        emitCanonical(call, canonicalEvent({ type: 'turn_start', turnId: 'turn_after_invalidation', scope: 'turn' }));
        emitCanonical(call, canonicalEvent({ type: 'message_start', turnId: 'turn_after_invalidation', scope: 'turn',
            message: assistantMessage('message_after_invalidation', []) }));
        emitCanonical(call, canonicalEvent({ type: 'message_update', turnId: 'turn_after_invalidation', scope: 'turn',
            messageId: 'message_after_invalidation', update: { kind: 'text_delta', text: 'answer after invalidation' } }));
        emitCanonical(call, canonicalEvent({ type: 'message_end', turnId: 'turn_after_invalidation', scope: 'turn',
            message: assistantMessage('message_after_invalidation', [{ type: 'text', text: 'answer after invalidation' }]) }));
        emitCanonical(call, canonicalEvent({ type: 'turn_end', turnId: 'turn_after_invalidation', scope: 'turn', status: 'completed' }));
        emitCanonical(call, canonicalEvent({ type: 'agent_end', scope: 'run', turnId: '__run__', status: 'completed' }));
        call.resolve();
        for (let index = 0; index < 8; index++) await flushPromises();

        expect(allText(responseDiv)).toContain('answer after invalidation');
        expect(allText(responseDiv)).toContain('domain effect pending');
    });

    it('keeps a capture-only reference and opens the known capture when no node exists', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'capture-only-conversation' });
        const openAgentDebug = jest.fn<NonNullable<ChatHost['openAgentDebug']>>(async () => undefined);
        const { view, containerEl, plugin } = createView({ chatHistoryManager: manager });
        Object.assign(plugin, { openAgentDebug });
        await view.onOpen();

        getTextArea(containerEl).value = 'capture only';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].options.onDebugReference?.({ captureId: 'capture_only_real' });
        streamCalls[0].reject(new Error('preparation failed'));
        for (let index = 0; index < 8; index++) await flushPromises();

        getTextArea(containerEl).value = 'capture-only success';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[1].options.onDebugReference?.({ captureId: 'capture_success_real' });
        streamCalls[1].onChunk('An answer without payload capture.');
        streamCalls[1].resolve();
        for (let index = 0; index < 8; index++) await flushPromises();
        await view.onClose();

        const restored = createView({ chatHistoryManager: manager });
        Object.assign(restored.plugin, { openAgentDebug });
        await restored.view.onOpen();
        for (let index = 0; index < 8; index++) await flushPromises();
        const persisted = (await manager.getTurns('capture-only-conversation'))[0]?.executionSummary;
        expect(persisted?.debug).toEqual({ captureId: 'capture_only_real', nodes: [] });
        expect(persisted?.steps).toEqual(expect.arrayContaining([
            expect.objectContaining({ kind: 'preparation', status: 'failed' }),
        ]));
        const completed = (await manager.getTurns('capture-only-conversation'))[1]?.executionSummary;
        expect(completed?.debug).toEqual({ captureId: 'capture_success_real', nodes: [] });
        expect(completed?.steps).toEqual(expect.arrayContaining([
            expect.objectContaining({ kind: 'preparation', status: 'succeeded' }),
        ]));
        expect(completed?.steps.filter(step => step.kind !== 'tool').every(step => step.status !== 'active')).toBe(true);
        const restoredResponse = getResponseDiv(restored.view);
        expect(allText(restoredResponse)).toContain('No exact Debug node is saved for this step.');
        const fallbackButton = getElementByClass(restoredResponse, 'thinking-status-debug-ref');
        fallbackButton.click();
        expect(openAgentDebug).toHaveBeenCalledWith(expect.objectContaining({
            captureId: 'capture_only_real',
        }));
        expect(openAgentDebug).not.toHaveBeenCalledWith(expect.objectContaining({
            nodeId: expect.any(String),
        }));
    });

    it('shows current provider reasoning only inside the folded THINKING section', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'reason about this';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].options.onReasoningChunk?.('first thought. ');
        streamCalls[0].options.onReasoningChunk?.('second thought.');
        streamCalls[0].onChunk('final answer only');
        await flushPromises();
        await flushPromises();
        runAnimationFrames();
        await flushPromises();

        const responseDiv = getResponseDiv(view);
        expect(getElementsByClass(responseDiv, 'thinking-status')).toHaveLength(1);
        const reasoningContent = getElementByClass(responseDiv, 'thinking-status-reasoning-content');
        expect(reasoningContent.hidden).toBe(true);
        getElementByClass(responseDiv, 'thinking-reasoning-toggle').click();
        expect(allText(reasoningContent)).toContain('first thought. second thought.');
        expect(allText(responseDiv)).toContain('final answer only');
        expect(allText(getElementByClass(responseDiv, 'assistant'))).not.toContain('first thought');

        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();

        expect(getElementsByClass(responseDiv, 'thinking-status')).toHaveLength(1);
        expect(allText(getElementByClass(responseDiv, 'thinking-status-reasoning-content'))).toContain('first thought. second thought.');
        expect(getElementByClass(responseDiv, 'thinking-status-summary').textContent).toBe('Thinking complete');
        expect(getElementByClass(responseDiv, 'thinking-status').getAttribute('aria-busy')).toBeNull();
        expect(getElementsByClass(responseDiv, 'pa-chat-role-loader-thinking')).toHaveLength(0);
        expect(view.chatHistory.map(({ hostProvenance: _provenance, runSourceSelection: _selection, inputLineage: _lineage, ...message }) => message)).toEqual([
            { role: 'user', content: 'reason about this' },
            { role: 'assistant', content: 'final answer only' },
        ]);
    });

    it('keeps current provider reasoning readable when completed turns are redrawn', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'first prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].options.onReasoningChunk?.('persisted reasoning');
        streamCalls[0].onChunk('first answer');
        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();

        getTextArea(containerEl).value = 'second prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[1].onChunk('second answer');
        streamCalls[1].resolve();
        await flushPromises();
        await flushPromises();

        const deleteButtons = getButtonsByClass(containerEl, 'delete-message-button');
        expect(deleteButtons).toHaveLength(4);
        deleteButtons[3].click();
        await flushPromises();
        await flushPromises();

        expect(view.chatHistory.map(({ hostProvenance: _provenance, runSourceSelection: _selection, inputLineage: _lineage, ...message }) => message)).toEqual([
            { role: 'user', content: 'first prompt' },
            { role: 'assistant', content: 'first answer' },
        ]);
        expect(allText(getElementByClass(containerEl, 'thinking-status-reasoning-content'))).toContain('persisted reasoning');
        expect(allText(getElementByClass(containerEl, 'assistant'))).not.toContain('persisted reasoning');
        expect(allText(containerEl)).not.toContain('second answer');
        expect(getElementsByClass(containerEl, 'thinking-status')).toHaveLength(1);
    });

    it.each(['ask again', 'cancel'])('keeps an old source request readable after reload without granting access when users %s', async (action) => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'source-choice-conversation' });
        const { view, containerEl } = createView({ chatHistoryManager: manager });
        await view.onOpen();
        getTextArea(containerEl).value = '只用当前笔记回答原因';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();

        const call = streamCalls[0];
        emitCanonical(call, canonicalEvent({ type: 'agent_start' }));
        emitCanonical(call, canonicalEvent({ type: 'turn_start' }));
        const decision = toolResultMessage('source_decision_1', {
            toolCallId: 'call_source_decision', toolName: 'request_source_decision',
            content: { promptText: '需要读取其他笔记吗？', includeInNextPrompt: false,
                metadata: { sourceDecisionRequest: true, requestedSource: 'other_notes',
                    boundary: { allowedPaths: ['current.md'], excludedPaths: [], webAllowed: false } } },
        });
        emitCanonical(call, canonicalEvent({ type: 'message_end', message: decision }));
        emitCanonical(call, canonicalEvent({ type: 'agent_end', status: 'needs_user' }));
        call.resolve();
        await flushPromises();
        await flushPromises();

        expect(view.chatHistory[1].canonicalTurn?.status).toBe('needs_user');
        expect(view.chatHistory[1].content).toBe('需要读取其他笔记吗？');
        expect(allText(containerEl)).toContain('需要读取其他笔记吗？');
        expect(allText(containerEl)).toContain('Earlier source request');
        expect(allText(containerEl)).not.toContain('Waiting for your choice');
        expect(allText(containerEl)).toContain('Its permission buttons are no longer available');
        expect(getElementsByClass(containerEl, 'pa-chat-source-decision-actions')).toHaveLength(1);
        await view.onClose();
        const restored = createView({ chatHistoryManager: manager });
        await restored.view.onOpen();
        for (let index = 0; index < 6; index++) await flushPromises();
        expect(restored.view.chatHistory[1].content).toBe('需要读取其他笔记吗？');
        expect(allText(restored.containerEl)).toContain('需要读取其他笔记吗？');
        expect(allText(restored.containerEl)).toContain('Earlier source request');
        expect(allText(restored.containerEl)).not.toContain('Waiting for your choice');
        expect(allText(restored.containerEl)).toContain('Its permission buttons are no longer available');
        expect(allText(restored.containerEl)).not.toContain('Allow for this task');
        expect(allText(restored.containerEl)).not.toContain('Keep my limit');
        expect(getElementsByClass(restored.containerEl, 'pa-chat-source-decision-actions')).toHaveLength(1);
        if (action === 'cancel') {
            getButtonByText(restored.containerEl, 'Cancel task').click();
            await flushPromises();
            expect(streamCalls).toHaveLength(1);
            expect(restored.view.chatHistory[1].canonicalTurn?.status).toBe('aborted');
            expect(getElementsByClass(restored.containerEl, 'pa-chat-source-decision-actions')).toHaveLength(0);
            await restored.view.onClose();
            const cancelled = createView({ chatHistoryManager: manager });
            await cancelled.view.onOpen();
            for (let index = 0; index < 6; index++) await flushPromises();
            expect(cancelled.view.chatHistory[1].canonicalTurn?.status).toBe('aborted');
            expect(getElementsByClass(cancelled.containerEl, 'pa-chat-source-decision-actions')).toHaveLength(0);
            return;
        }
        getTextArea(restored.containerEl).value = '请只根据当前笔记重新回答';
        void getButtonByText(restored.containerEl, 'Ask').click();
        await flushPromises();
        expect(streamCalls[1].prompt).toBe('请只根据当前笔记重新回答');
        expect(streamCalls[1].options).not.toHaveProperty('sourceDecisionContinuation');
        streamCalls[1].onChunk('新回答');
        streamCalls[1].resolve();
        await flushPromises();
        await flushPromises();
        expect(restored.view.chatHistory[1].canonicalTurn?.status).toBe('needs_user');
        expect(restored.view.chatHistory[3].content).toBe('新回答');
    });

    it('renders canonical lifecycle phases without duplicate legacy chunks', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'use memory before answering';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();

        const call = streamCalls[0];
        const responseDiv = getResponseDiv(view);
        emitCanonical(call, canonicalEvent({ type: 'agent_start', scope: 'run', turnId: '__run__' }));
        emitCanonical(call, canonicalEvent({ type: 'turn_start', turnId: 'turn_1', scope: 'turn' }));
        const userMessage: Extract<PaAgentMessage, { role: 'user' }> = {
            role: 'user',
            id: 'user_1',
            content: 'use memory before answering',
            timestamp: 100,
        };
        emitCanonical(call, canonicalEvent({ type: 'message_start', turnId: 'turn_1', scope: 'turn', message: userMessage }));
        emitCanonical(call, canonicalEvent({ type: 'message_end', turnId: 'turn_1', scope: 'turn', message: userMessage }));
        const firstAssistant = assistantMessage('assistant_1', []);
        emitCanonical(call, canonicalEvent({ type: 'message_start', turnId: 'turn_1', scope: 'turn', message: firstAssistant }));
        emitCanonical(call, canonicalEvent({
            type: 'message_update',
            turnId: 'turn_1',
            scope: 'turn',
            messageId: 'assistant_1',
            update: { kind: 'text_delta', text: 'Draft answer before tools.' },
        }));
        await flushPromises();
        await flushPromises();
        runAnimationFrames();
        await flushPromises();

        expect(allText(getElementByClass(responseDiv, 'assistant'))).toContain('Draft answer before tools.');
        call.onChunk('legacy duplicate snapshot');
        await flushPromises();
        await flushPromises();
        expect(allText(responseDiv)).not.toContain('legacy duplicate snapshot');

        emitCanonical(call, canonicalEvent({
            type: 'message_update',
            turnId: 'turn_1',
            scope: 'turn',
            messageId: 'assistant_1',
            update: { kind: 'toolcall_start', toolCallId: 'call_memory', name: 'search_memory', index: 0 },
            metadata: { reclassifiedPendingText: 'Draft answer before tools.' },
        }));
        await flushPromises();
        await flushPromises();
        await new Promise(resolve => setTimeout(resolve, 40));

        expect(allText(getElementByClass(responseDiv, 'assistant'))).not.toContain('Draft answer before tools.');
        expect(allText(responseDiv)).toContain('Working on: Draft answer before tools.');

        emitCanonical(call, canonicalEvent({
            type: 'message_end',
            turnId: 'turn_1',
            scope: 'turn',
            message: assistantMessage('assistant_1', [
                { type: 'thinking', text: 'Draft answer before tools.' },
                { type: 'toolCall', id: 'call_memory', name: 'search_memory', input: { query: 'launch' }, index: 0 },
            ]),
        }));
        emitCanonical(call, canonicalEvent({
            type: 'tool_execution_start',
            turnId: 'turn_1',
            scope: 'turn',
            toolCallId: 'call_memory',
            toolName: 'search_memory',
            input: { query: 'launch' },
        }));
        emitCanonical(call, canonicalEvent({
            type: 'tool_execution_end',
            turnId: 'turn_1',
            scope: 'turn',
            toolCallId: 'call_memory',
            toolName: 'search_memory',
            outcome: 'success',
        }));
        const toolResult = toolResultMessage('tool_result_1');
        emitCanonical(call, canonicalEvent({
            type: 'message_start',
            turnId: 'turn_1',
            scope: 'turn',
            message: toolResult,
        }));
        emitCanonical(call, canonicalEvent({
            type: 'message_end',
            turnId: 'turn_1',
            scope: 'turn',
            message: toolResult,
        }));
        emitCanonical(call, canonicalEvent({
            type: 'turn_end',
            turnId: 'turn_1',
            scope: 'turn',
            status: 'tool_results_ready',
            toolResults: [toolResult],
        }));
        emitCanonical(call, canonicalEvent({ type: 'turn_start', turnId: 'turn_2', scope: 'turn' }));
        const finalAssistant = assistantMessage('assistant_2', []);
        emitCanonical(call, canonicalEvent({
            type: 'message_start',
            turnId: 'turn_2',
            scope: 'turn',
            message: finalAssistant,
        }));
        emitCanonical(call, canonicalEvent({
            type: 'message_update',
            turnId: 'turn_2',
            scope: 'turn',
            messageId: 'assistant_2',
            update: { kind: 'text_delta', text: 'Final answer from Memory.' },
        }));
        emitCanonical(call, canonicalEvent({
            type: 'message_end',
            turnId: 'turn_2',
            scope: 'turn',
            message: assistantMessage('assistant_2', [{ type: 'text', text: 'Final answer from Memory.' }]),
        }));
        emitCanonical(call, canonicalEvent({
            type: 'turn_end',
            turnId: 'turn_2',
            scope: 'turn',
            status: 'completed',
        }));
        emitCanonical(call, canonicalEvent({
            type: 'agent_end',
            scope: 'run',
            turnId: '__run__',
            status: 'completed',
            metadata: { finalTurnId: 'turn_2' },
        }));
        call.resolve();
        await flushPromises();
        await flushPromises();

        expect(view.chatHistory).toHaveLength(2);
        expect(view.chatHistory[1]).toMatchObject({
            role: 'assistant',
            content: 'Final answer from Memory.',
            memoryMetadata: {
                hasMemoryContent: true,
                allowedMemorySourcePaths: ['memory/launch.md'],
            },
        });
        expect(view.chatHistory[1].canonicalTurn?.runId).toBe('run_ui_1');
        expect(view.chatHistory[1].canonicalTurn?.turnId).toBe('turn_2');
        expect(allText(responseDiv)).toContain('Context Used');
        expect(allText(responseDiv)).toContain('Selected Memory');
        expect(allText(getElementByClass(responseDiv, 'assistant'))).toContain('Final answer from Memory.');
        expect(allText(getElementByClass(responseDiv, 'assistant'))).not.toContain('legacy duplicate snapshot');
    });

    it('renders canonical host pre-context as Context Used and persists it with history', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'check unresolved wikilinks';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();

        const call = streamCalls[0];
        const responseDiv = getResponseDiv(view);
        const hostContext = {
            skills: [{
                id: 'pa-vault-link-health',
                content: 'Use bounded read-only vault link checks.',
            }],
            contextUsed: [{
                category: 'skill-guide',
                label: 'pa-vault-link-health',
                sources: [{ path: 'skills/pa-vault-link-health/SKILL.md' }],
                citationEligible: false,
            }],
            sourceRecords: [{
                kind: 'skill-guide',
                dedupKey: 'skill:pa-vault-link-health',
                providerId: 'skill-context',
                capabilityName: 'skill-context',
                sourceBoundary: 'skill-context',
                title: 'pa-vault-link-health',
                citationEligible: false,
                statusOnly: true,
            }],
        };
        emitCanonical(call, canonicalEvent({ type: 'agent_start', runId: 'run_skill_1', scope: 'run', turnId: '__run__' }));
        emitCanonical(call, canonicalEvent({
            type: 'turn_start',
            runId: 'run_skill_1',
            turnId: 'turn_skill_1',
            scope: 'turn',
            metadata: { hostContext },
        }));
        const userMessage: Extract<PaAgentMessage, { role: 'user' }> = {
            role: 'user',
            id: 'user_skill_1',
            content: 'check unresolved wikilinks',
            timestamp: 100,
        };
        emitCanonical(call, canonicalEvent({
            type: 'message_start',
            runId: 'run_skill_1',
            turnId: 'turn_skill_1',
            scope: 'turn',
            message: userMessage,
        }));
        emitCanonical(call, canonicalEvent({
            type: 'message_end',
            runId: 'run_skill_1',
            turnId: 'turn_skill_1',
            scope: 'turn',
            message: userMessage,
        }));
        emitCanonical(call, canonicalEvent({
            type: 'message_end',
            runId: 'run_skill_1',
            turnId: 'turn_skill_1',
            scope: 'turn',
            message: assistantMessage('assistant_skill_1', [
                { type: 'toolCall', id: 'call_memory_skill', name: 'search_memory', input: { query: 'wikilinks' }, index: 0 },
            ]),
        }));
        emitCanonical(call, canonicalEvent({
            type: 'tool_execution_start',
            runId: 'run_skill_1',
            turnId: 'turn_skill_1',
            scope: 'turn',
            toolCallId: 'call_memory_skill',
            toolName: 'search_memory',
            input: { query: 'wikilinks' },
        }));
        emitCanonical(call, canonicalEvent({
            type: 'tool_execution_end',
            runId: 'run_skill_1',
            turnId: 'turn_skill_1',
            scope: 'turn',
            toolCallId: 'call_memory_skill',
            toolName: 'search_memory',
            outcome: 'success',
        }));
        const memoryToolResult = toolResultMessage('tool_result_skill_memory');
        emitCanonical(call, canonicalEvent({
            type: 'message_end',
            runId: 'run_skill_1',
            turnId: 'turn_skill_1',
            scope: 'turn',
            message: memoryToolResult,
        }));
        emitCanonical(call, canonicalEvent({
            type: 'turn_end',
            runId: 'run_skill_1',
            turnId: 'turn_skill_1',
            scope: 'turn',
            status: 'tool_results_ready',
            toolResults: [memoryToolResult],
        }));
        emitCanonical(call, canonicalEvent({
            type: 'turn_start',
            runId: 'run_skill_1',
            turnId: 'turn_skill_2',
            scope: 'turn',
            metadata: { hostContext },
        }));
        emitCanonical(call, canonicalEvent({
            type: 'message_end',
            runId: 'run_skill_1',
            turnId: 'turn_skill_2',
            scope: 'turn',
            message: assistantMessage('assistant_skill_2', [{ type: 'text', text: 'Use the link-health workflow.' }]),
        }));
        emitCanonical(call, canonicalEvent({
            type: 'turn_end',
            runId: 'run_skill_1',
            turnId: 'turn_skill_2',
            scope: 'turn',
            status: 'completed',
        }));
        emitCanonical(call, canonicalEvent({
            type: 'agent_end',
            runId: 'run_skill_1',
            scope: 'run',
            turnId: '__run__',
            status: 'completed',
            metadata: { finalTurnId: 'turn_skill_2' },
        }));
        call.resolve();
        await flushPromises();
        await flushPromises();

        expect(allText(responseDiv)).toContain('Context Used');
        expect(allText(responseDiv)).toContain('pa-vault-link-health');
        const canonicalTurn = view.chatHistory[1].canonicalTurn;
        expect(canonicalTurn).toMatchObject({
            runId: 'run_skill_1',
            turnId: 'turn_skill_2',
            contextUsed: [expect.objectContaining({ category: 'skill-guide' })],
            sourceRecords: [expect.objectContaining({ kind: 'skill-guide' })],
        });
        const skillSourceRecords = canonicalTurn?.sourceRecords?.filter((record) => record.kind === 'skill-guide') ?? [];
        expect(skillSourceRecords).toHaveLength(1);
        expect(skillSourceRecords[0]).toMatchObject({ turnId: 'turn_skill_1' });
        expect(canonicalTurn?.messages.map((message) => message.role)).toEqual([
            'user',
            'assistant',
            'toolResult',
            'assistant',
        ]);
        expect(canonicalTurn?.messages.some((message) =>
            message.role === 'toolResult' && message.toolName === 'skill-context')).toBe(false);
        expect(view.chatHistory[1].memoryMetadata).toEqual(expect.objectContaining({
            hasMemoryContent: true,
            sourceRecords: expect.arrayContaining([expect.objectContaining({ kind: 'skill-guide' })]),
            contextUsed: expect.arrayContaining([expect.objectContaining({ category: 'skill-guide' })]),
        }));

        getTextArea(containerEl).value = 'second prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[1].onChunk('second answer');
        streamCalls[1].resolve();
        await flushPromises();
        await flushPromises();

        getButtonsByClass(containerEl, 'delete-message-button')[3].click();
        await flushPromises();
        await flushPromises();

        expect(allText(containerEl)).toContain('Context Used');
        expect(allText(containerEl)).toContain('pa-vault-link-health');
        expect(allText(containerEl)).toContain('Selected Memory');
    });

    it('renders canonical warning metadata outside the answer body and preserves it on redraw', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'answer with warning';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();

        const firstCall = streamCalls[0];
        emitCanonical(firstCall, canonicalEvent({ type: 'agent_start', runId: 'run_warn_1', scope: 'run', turnId: '__run__' }));
        emitCanonical(firstCall, canonicalEvent({ type: 'turn_start', runId: 'run_warn_1', turnId: 'turn_warn_1', scope: 'turn' }));
        emitCanonical(firstCall, canonicalEvent({
            type: 'message_end',
            runId: 'run_warn_1',
            turnId: 'turn_warn_1',
            scope: 'turn',
            message: assistantMessage('assistant_warn_1', [{ type: 'text', text: 'Answer from available context.' }]),
        }));
        emitCanonical(firstCall, canonicalEvent({
            type: 'turn_end',
            runId: 'run_warn_1',
            turnId: 'turn_warn_1',
            scope: 'turn',
            status: 'completed_with_warning',
        }));
        emitCanonical(firstCall, canonicalEvent({
            type: 'agent_end',
            runId: 'run_warn_1',
            scope: 'run',
            turnId: '__run__',
            status: 'completed_with_warning',
            metadata: {
                finalTurnId: 'turn_warn_1',
                warnings: [{
                    type: 'required_capability_missing',
                    message: 'Answer may be incomplete',
                    capability: 'webSearch',
                }],
            },
        }));
        firstCall.resolve();
        await flushPromises();
        await flushPromises();

        expect(allText(containerEl)).toContain('Answer may be incomplete');
        expect(allText(getElementByClass(getResponseDiv(view), 'assistant'))).not.toContain('Answer may be incomplete');
        expect(view.chatHistory[1].runtimeWarnings).toEqual([expect.objectContaining({
            type: 'required_capability_missing',
            capability: 'webSearch',
        })]);

        getTextArea(containerEl).value = 'second answer';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[1].onChunk('second answer body');
        streamCalls[1].resolve();
        await flushPromises();
        await flushPromises();

        const deleteButtons = getButtonsByClass(containerEl, 'delete-message-button');
        deleteButtons[3].click();
        await flushPromises();
        await flushPromises();

        expect(view.chatHistory).toHaveLength(2);
        expect(allText(containerEl)).toContain('Answer may be incomplete');
        expect(allText(containerEl)).not.toContain('second answer body');
    });

    it.each([false, true])('keeps one zero-source reduction row live, saved and reloaded (budget=%s)', async (budgetLimited) => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'receipt-conversation' });
        const { view, containerEl } = createView({ chatHistoryManager: manager });
        await view.onOpen();
        getTextArea(containerEl).value = 'continue a long conversation';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        const call = streamCalls[0];
        emitCanonical(call, canonicalEvent({ type: 'agent_start' }));
        emitCanonical(call, canonicalEvent({ type: 'turn_start' }));
        emitCanonical(call, canonicalEvent({
            type: 'turn_end', status: 'tool_results_ready',
            metadata: { metrics: [{ type: 'context_projection', outcome: { admission: 'fit', historyCompressed: true } }] },
        }));
        expect(allText(getElementByClass(containerEl, 'context-reduction'))).toBe('Context was shortened');
        expect(getElementsByClass(containerEl, 'context-reduction')).toHaveLength(1);

        emitCanonical(call, canonicalEvent({ type: 'turn_start', turnId: 'turn_2' }));
        emitCanonical(call, canonicalEvent({
            type: 'message_end', turnId: 'turn_2',
            message: assistantMessage('answer', [{ type: 'text', text: 'Continuing our discussion.' }]),
        }));
        const metric = { type: 'context_projection', outcome: { admission: 'fit', toolResultsCompacted: 3, budgetLimited } };
        emitCanonical(call, canonicalEvent({
            type: 'turn_end', turnId: 'turn_2', status: 'completed',
            metadata: { metrics: [metric, metric, { type: 'context_projection', outcome: { admission: 'local_overflow', budgetLimited: true } }] },
        }));
        emitCanonical(call, canonicalEvent({ type: 'agent_end', status: 'completed', metadata: { finalTurnId: 'turn_2' } }));
        call.resolve();
        await flushPromises();
        await flushPromises();

        const label = budgetLimited ? 'Context was limited to fit this request' : 'Context was shortened';
        const receipt = { historyCompressed: true, toolContextReduced: true, budgetLimited };
        expect(getElementsByClass(containerEl, 'context-reduction')).toHaveLength(1);
        expect(allText(getElementByClass(containerEl, 'context-reduction'))).toBe(label);
        expect(view.chatHistory[1].memoryMetadata).toMatchObject({
            hasMemoryContent: false,
            allowedMemorySourcePaths: [],
            contextTrace: { usedSourceCount: 0, usedMemoryCount: 0, skippedScopeCount: 0, reduction: receipt },
        });
        expect(view.chatHistory[1].memoryMetadata?.contextUsed).toBeUndefined();
        expect((await store.getTurns('receipt-conversation'))[0].memoryMetadata?.contextTrace?.reduction).toEqual(receipt);
        const restored = createView({ chatHistoryManager: manager });
        await restored.view.onOpen();
        await flushPromises();
        await flushPromises();
        expect(getElementsByClass(restored.containerEl, 'context-reduction')).toHaveLength(1);
        expect(allText(getElementByClass(restored.containerEl, 'context-reduction'))).toBe(label);
        expect(restored.view.chatHistory[1].memoryMetadata?.contextTrace?.reduction).toEqual(receipt);
    });

    it.each([
        { locale: 'en', ask: 'Ask', title: 'Request is too long', detail: 'The current context is too long to continue.', earlierInvocation: false },
        { locale: 'zh', ask: '提问', title: '请求过长', detail: '当前上下文过长，无法继续处理。', earlierInvocation: true },
    ])('explains local overflow in $locale, including a rejected fallback after an earlier invocation', async ({ locale, ask, title, detail, earlierInvocation }) => {
        (globalThis.window as typeof globalThis.window & { i18next?: { language?: string } }).i18next = { language: locale };
        const chatHistoryManager = createWritableChatHistoryManager();
        const { view, containerEl } = createView({ chatHistoryManager });
        await view.onOpen();
        getTextArea(containerEl).value = 'oversized current input';
        void getButtonByText(containerEl, ask).click();
        await flushPromises();
        const call = streamCalls[0];
        emitCanonical(call, canonicalEvent({ type: 'agent_start' }));
        emitCanonical(call, canonicalEvent({ type: 'turn_start' }));
        const diagnostics = [{ type: 'context_local_overflow', message: 'INTERNAL_OVERFLOW_DETAIL' }];
        emitCanonical(call, canonicalEvent({
            type: 'turn_end', status: 'error', metadata: {
                diagnostics,
                metrics: [
                    ...(earlierInvocation ? [{ type: 'context_projection', outcome: { admission: 'fit', historyCompressed: true } }] : []),
                    { type: 'context_projection', outcome: { admission: 'local_overflow', budgetLimited: true } },
                ],
            },
        }));
        emitCanonical(call, canonicalEvent({ type: 'agent_end', status: 'error', metadata: { diagnostics } }));
        call.reject(new Error('PA Agent canonical runtime failed: INTERNAL_OVERFLOW_DETAIL'));
        await flushPromises();
        await flushPromises();

        expect(getElementByClass(containerEl, 'thinking-status-summary').textContent).toBe(title);
        expect(allText(containerEl)).toContain(detail);
        expect(allText(containerEl)).not.toContain('INTERNAL_OVERFLOW_DETAIL');
        expect(getElementsByClass(containerEl, 'thinking-status-warning-item')).toHaveLength(1);
        expect(getElementsByClass(containerEl, 'context-reduction')).toHaveLength(earlierInvocation ? 1 : 0);
        expect(view.chatHistory).toHaveLength(0);
        expect(streamCalls).toHaveLength(1);
        expect(chatHistoryManager.startConversation).toHaveBeenCalledTimes(1);
        expect(chatHistoryManager.recordTurn).toHaveBeenCalledTimes(2);
    });

    it.each([
        { locale: 'en', ask: 'Ask', title: 'Request is too long', detail: "The request exceeds the AI provider's context capacity", reject: false },
        { locale: 'zh', ask: '提问', title: '请求过长', detail: '本次请求超过 AI 服务商可处理的上下文容量', reject: true },
    ])('explains terminal provider context overflow in $locale without showing an earlier recoverable rejection', async ({ locale, ask, title, detail, reject }) => {
        (globalThis.window as typeof globalThis.window & { i18next?: { language?: string } }).i18next = { language: locale };
        const { view, containerEl } = createView();
        await view.onOpen();
        getTextArea(containerEl).value = 'Describe this material';
        void getButtonByText(containerEl, ask).click();
        await flushPromises();
        const call = streamCalls[0];
        const diagnostics = [{ type: 'provider_context_overflow', message: 'PRIVATE_PROVIDER_BODY', detail: 'PRIVATE_PROVIDER_DETAIL' }];
        emitCanonical(call, canonicalEvent({ type: 'agent_start' }));
        emitCanonical(call, canonicalEvent({ type: 'turn_start' }));
        emitCanonical(call, canonicalEvent({ type: 'turn_end', status: 'error', metadata: { diagnostics } }));
        expect(getElementsByClass(containerEl, 'thinking-status-warning-item')).toHaveLength(0);
        expect(allText(containerEl)).not.toContain(title);
        emitCanonical(call, canonicalEvent({ type: 'turn_start', turnId: 'overflow_retry' }));
        emitCanonical(call, canonicalEvent({ type: 'turn_end', turnId: 'overflow_retry', status: 'error', metadata: { diagnostics } }));
        emitCanonical(call, canonicalEvent({ type: 'agent_end', status: 'incomplete',
            metadata: { finalTurnId: 'overflow_retry', diagnostics } }));
        if (reject) call.reject(new Error('PRIVATE_PROVIDER_BODY'));
        else call.resolve();
        await flushPromises();
        await flushPromises();
        expect(getElementByClass(containerEl, 'thinking-status-summary').textContent).toBe(title);
        expect(getElementsByClass(containerEl, 'thinking-status-warning-item')).toHaveLength(1);
        expect(allText(containerEl)).toContain(detail);
        expect(allText(containerEl)).not.toContain('PRIVATE_PROVIDER_BODY');
        expect(allText(containerEl)).not.toContain('PRIVATE_PROVIDER_DETAIL');
        expect(allText(containerEl)).not.toContain('provider_context_overflow');
    });

    it('does not retain a provider context overflow warning after successful recovery', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();
        getTextArea(containerEl).value = 'Describe this material';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        const call = streamCalls[0];
        emitCanonical(call, canonicalEvent({ type: 'agent_start' }));
        emitCanonical(call, canonicalEvent({ type: 'turn_start' }));
        emitCanonical(call, canonicalEvent({ type: 'turn_end', status: 'error',
            metadata: { diagnostics: [{ type: 'provider_context_overflow' }] } }));
        expect(getElementsByClass(containerEl, 'thinking-status-warning-item')).toHaveLength(0);
        emitCanonical(call, canonicalEvent({ type: 'turn_start', turnId: 'recovered_turn' }));
        emitCanonical(call, canonicalEvent({ type: 'message_end', turnId: 'recovered_turn',
            message: assistantMessage('recovered_answer', [{ type: 'text', text: 'The requested answer.' }]) }));
        emitCanonical(call, canonicalEvent({ type: 'turn_end', turnId: 'recovered_turn', status: 'completed' }));
        emitCanonical(call, canonicalEvent({ type: 'agent_end', status: 'completed', metadata: { finalTurnId: 'recovered_turn' } }));
        call.resolve();
        await flushPromises();
        await flushPromises();
        expect(getElementsByClass(containerEl, 'thinking-status-warning-item')).toHaveLength(0);
        expect(allText(containerEl)).not.toContain('Request is too long');
        expect(view.chatHistory[1]).toMatchObject({ content: 'The requested answer.', canonicalTurn: { status: 'completed' } });
        expect(view.chatHistory[1].runtimeWarnings ?? []).toEqual([]);
    });

    it('withdraws textual tool envelopes when the provider omitted native calls', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();
        getTextArea(containerEl).value = 'read the selected note';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        const call = streamCalls[0];
        const text = 'Need to read first. <tool_calls></tool_calls>';
        const diagnostics = [{ type: 'provider_tool_calls_missing' }];
        emitCanonical(call, canonicalEvent({ type: 'agent_start' }));
        emitCanonical(call, canonicalEvent({ type: 'turn_start' }));
        emitCanonical(call, canonicalEvent({ type: 'message_update', messageId: 'missing-native',
            update: { kind: 'text_delta', text } }));
        emitCanonical(call, canonicalEvent({ type: 'message_end', message: {
            ...assistantMessage('missing-native', [{ type: 'text', text }]), providerCompletion: 'tool_calls',
        } }));
        emitCanonical(call, canonicalEvent({ type: 'turn_end', status: 'incomplete', metadata: { diagnostics } }));
        emitCanonical(call, canonicalEvent({ type: 'agent_end', status: 'incomplete', metadata: { diagnostics } }));
        call.resolve();
        await flushPromises();
        await flushPromises();
        expect(allText(getElementByClass(getResponseDiv(view), 'assistant'))).not.toContain(text);
        expect(view.chatHistory[1]).toMatchObject({ content: '', canonicalTurn: { status: 'incomplete' } });
        expect(getElementByClass(containerEl, 'thinking-status-summary').textContent).toBe('Answer incomplete');
    });

    it('renders canonical incomplete diagnostics without writing them into the answer body', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'answer with no final text';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();

        const call = streamCalls[0];
        const diagnostics = [{
            type: 'assistant_empty_response',
            message: 'Assistant stream ended after thinking without final answer text.',
        }];
        emitCanonical(call, canonicalEvent({ type: 'agent_start', runId: 'run_empty_1', scope: 'run', turnId: '__run__' }));
        emitCanonical(call, canonicalEvent({ type: 'turn_start', runId: 'run_empty_1', turnId: 'turn_empty_1', scope: 'turn' }));
        emitCanonical(call, canonicalEvent({
            type: 'message_end',
            runId: 'run_empty_1',
            turnId: 'turn_empty_1',
            scope: 'turn',
            message: assistantMessage('assistant_empty_1', [{ type: 'thinking', text: 'working' }]),
        }));
        emitCanonical(call, canonicalEvent({
            type: 'turn_end',
            runId: 'run_empty_1',
            turnId: 'turn_empty_1',
            scope: 'turn',
            status: 'incomplete',
            metadata: { diagnostics },
        }));
        emitCanonical(call, canonicalEvent({
            type: 'agent_end',
            runId: 'run_empty_1',
            scope: 'run',
            turnId: '__run__',
            status: 'incomplete',
            metadata: {
                finalTurnId: 'turn_empty_1',
                diagnostics,
            },
        }));
        call.resolve();
        await flushPromises();
        await flushPromises();

        expect(getElementByClass(containerEl, 'thinking-status-summary').textContent).toBe('Answer incomplete');
        expect(getElementsByClass(containerEl, 'thinking-status-warning-item')).toHaveLength(1);
        expect(allText(containerEl)).toContain('No final answer was produced.');
        expect(allText(containerEl)).not.toContain('Assistant stream ended after thinking without final answer text.');
        expect(allText(getElementByClass(getResponseDiv(view), 'assistant'))).not.toContain('No final answer was produced.');
        expect(view.chatHistory[1]).toMatchObject({
            role: 'assistant',
            content: '',
            canonicalTurn: expect.objectContaining({ status: 'incomplete' }),
            runtimeWarnings: [expect.objectContaining({ type: 'assistant_empty_response' })],
        });
    });

    it('shows and retains the Agent explanation when it explicitly reports an incomplete task', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();
        getTextArea(containerEl).value = '只用当前笔记回答；如果无法读取，请说明任务未完成。';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        const call = streamCalls[0];
        const explanation = '当前笔记已被排除，本轮无法完成。';
        emitCanonical(call, canonicalEvent({ type: 'agent_start' }));
        emitCanonical(call, canonicalEvent({ type: 'turn_start' }));
        call.options.onCommittedFinalText?.(explanation);
        emitCanonical(call, canonicalEvent({ type: 'turn_end', status: 'incomplete' }));
        emitCanonical(call, canonicalEvent({ type: 'agent_end', status: 'incomplete',
            metadata: { reason: 'agent_reported_incomplete' } }));
        call.resolve();
        await flushPromises();
        await flushPromises();
        expect(allText(getElementByClass(getResponseDiv(view), 'assistant'))).toContain(explanation);
        expect(view.chatHistory[1]).toMatchObject({
            content: explanation,
            canonicalTurn: { status: 'incomplete', committedFinalText: explanation },
        });
        await view.onClose();
    });

    it('keeps an incomplete ordinary question out of Writing recovery when native writing is available', async () => {
        const { view, plugin, containerEl } = createView();
        const versions = new WritingVersionService(new MemoryChatHistoryStore());
        Object.assign(plugin, { writingVersions: versions, writingOutputProtocol: 'native',
            prepareWritingStyleForScene: jest.fn() });
        try {
            await view.onOpen();
            getTextArea(containerEl).value = '这些模型在“coding领域”达到 AGI 了吗？';
            void getButtonByText(containerEl, 'Ask').click();
            await flushPromises();
            const call = streamCalls[0];
            expect(call.options.writingRequest).toBeUndefined();
            emitCanonical(call, canonicalEvent({ type: 'agent_start' }));
            emitCanonical(call, canonicalEvent({ type: 'turn_start' }));
            emitCanonical(call, canonicalEvent({ type: 'turn_end', status: 'incomplete' }));
            emitCanonical(call, canonicalEvent({ type: 'agent_end', status: 'incomplete' }));
            call.resolve();
            await flushPromises();
            await flushPromises();
            expect(view.chatHistory[1].canonicalTurn?.status).toBe('incomplete');
            expect(view.chatHistory[1].writingRecovery).toBeUndefined();
            expect(allText(containerEl)).not.toContain('Select the intended text from the original response');
            expect(getElementByClass(containerEl, 'thinking-status-summary').textContent).toBe('Answer incomplete');
        } finally {
            await view.onClose();
            versions.dispose();
        }
    });

    it('does not render canonical runtime instructions verbatim', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'answer with runtime instruction';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();

        const call = streamCalls[0];
        emitCanonical(call, canonicalEvent({ type: 'agent_start', runId: 'run_runtime_1', scope: 'run', turnId: '__run__' }));
        emitCanonical(call, canonicalEvent({
            type: 'turn_start',
            runId: 'run_runtime_1',
            turnId: 'turn_runtime_1',
            scope: 'turn',
            metadata: {
                runtimeInstruction: 'SECRET_CORRECTIVE_RUNTIME_INSTRUCTION',
            },
        }));
        emitCanonical(call, canonicalEvent({
            type: 'message_end',
            runId: 'run_runtime_1',
            turnId: 'turn_runtime_1',
            scope: 'turn',
            message: assistantMessage('assistant_runtime_1', [{ type: 'text', text: 'Final answer.' }]),
        }));
        emitCanonical(call, canonicalEvent({
            type: 'turn_end',
            runId: 'run_runtime_1',
            turnId: 'turn_runtime_1',
            scope: 'turn',
            status: 'completed',
        }));
        emitCanonical(call, canonicalEvent({
            type: 'agent_end',
            runId: 'run_runtime_1',
            scope: 'run',
            turnId: '__run__',
            status: 'completed',
            metadata: { finalTurnId: 'turn_runtime_1' },
        }));
        call.resolve();
        await flushPromises();
        await flushPromises();

        expect(allText(getResponseDiv(view))).toContain('Context selection · Completed');
        expect(allText(getResponseDiv(view))).not.toContain('SECRET_CORRECTIVE_RUNTIME_INSTRUCTION');
        expect(allText(getElementByClass(getResponseDiv(view), 'assistant'))).toContain('Final answer.');
    });

    it('keeps failed turns out of model history and retries through the normal send path', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'try a fragile answer';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();

        streamCalls[0].reject(new Error('network failed'));
        await flushPromises();
        await flushPromises();

        expect(view.chatHistory).toEqual([]);
        expect(allText(containerEl)).toContain('The answer did not finish.');
        getButtonByClass(containerEl, 'retry-message-button').click();
        await flushPromises();

        expect(streamCalls).toHaveLength(2);
        expect(streamCalls[1].prompt).toBe('try a fragile answer');
        expect(streamCalls[1].chatHistory).toEqual([]);
        expect(streamCalls[1].options.memoryMode).toBe('auto');
    });

    it('records typed partial-output terminal events before the error row', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'partial protocol error';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();

        streamCalls[0].options.onEvent?.({
            kind: 'partial-output-error',
            turnId: 'turn-test',
            seq: 1,
            timestamp: 0,
            category: 'Error',
        } as never);
        streamCalls[0].reject(new Error('stream interrupted'));
        await flushPromises();
        await flushPromises();

        expect(view.chatHistory).toEqual([]);
        expect(allText(containerEl)).toContain('Answer stopped early.');
        expect(allText(containerEl)).toContain('The answer did not finish.');
    });

    it('keeps cancelled turns retryable through the normal send path', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'cancelled prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();

        const call = streamCalls[0];
        getButtonByClass(containerEl, 'cancel-button').click();
        call.reject(new DOMException('Aborted', 'AbortError'));
        await flushPromises();
        await flushPromises();

        expect(view.chatHistory).toEqual([]);
        expect(allText(containerEl)).toContain('Generation cancelled');
        getButtonByClass(containerEl, 'retry-message-button').click();
        await flushPromises();

        expect(streamCalls).toHaveLength(2);
        expect(streamCalls[1].prompt).toBe('cancelled prompt');
        expect(streamCalls[1].chatHistory).toEqual([]);
        expect(streamCalls[1].options.memoryMode).toBe('auto');
    });

    it('persists a bounded terminal tool fact for a cancelled run without late material', async () => {
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store, generateId: () => 'cancelled-tool-facts-conversation' });
        const { view, containerEl } = createView({ chatHistoryManager: manager });
        await view.onOpen();

        getTextArea(containerEl).value = 'cancel while independent code runs';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        const call = streamCalls[0];
        emitCanonical(call, canonicalEvent({ type: 'agent_start', runId: 'runtime_cancelled' }));
        emitCanonical(call, canonicalEvent({ type: 'turn_start', runId: 'runtime_cancelled' }));
        emitCanonical(call, canonicalEvent({
            type: 'message_start',
            runId: 'runtime_cancelled',
            message: assistantMessage('message_tool', []),
        }));
        emitCanonical(call, canonicalEvent({
            type: 'message_end',
            runId: 'runtime_cancelled',
            message: assistantMessage('message_tool', [
                { type: 'toolCall', id: 'call_execute', name: 'execute_code', input: { code: 'return 1' } },
            ]),
        }));
        emitCanonical(call, canonicalEvent({
            type: 'tool_execution_start',
            runId: 'runtime_cancelled',
            toolCallId: 'call_execute',
            toolName: 'execute_code',
        }));

        getButtonByClass(containerEl, 'cancel-button').click();
        const lateMetadata = {
            timing: { elapsedMs: 37 },
            promptText: 'LATE_TOOL_BODY',
            sourceRecords: [{ path: 'B170/late.md' }],
        };
        emitCanonical(call, canonicalEvent({
            type: 'tool_execution_end',
            runId: 'runtime_cancelled',
            toolCallId: 'call_execute',
            toolName: 'execute_code',
            outcome: 'abort_timeout',
            metadata: lateMetadata,
        }));
        emitCanonical(call, canonicalEvent({
            type: 'tool_execution_end',
            runId: 'foreign_run',
            toolCallId: 'call_execute',
            toolName: 'execute_code',
            outcome: 'success',
            metadata: lateMetadata,
        }));
        call.reject(new DOMException('Aborted', 'AbortError'));
        await waitForTurnCompletion(view);

        const persisted = (await store.getTurns('cancelled-tool-facts-conversation'))[0];
        expect(persisted?.assistant.agentExecution).toMatchObject({ state: 'cancelled' });
        const toolSteps = persisted?.executionSummary?.steps.filter(step => step.kind === 'tool') ?? [];
        expect(toolSteps).toHaveLength(1);
        expect(toolSteps[0]).toMatchObject({
            status: 'stopped',
            outcome: 'abort_timeout',
            toolName: 'execute_code',
            toolCallId: 'call_execute',
        });
        expect(JSON.stringify(persisted)).not.toContain('LATE_TOOL_BODY');
        expect(JSON.stringify(persisted)).not.toContain('B170/late.md');
        expect(allText(containerEl)).not.toContain('LATE_TOOL_BODY');
    });

    it('hands off composer focus and keeps Ask disabled while Stop is settling', async () => {
        const documentLike = { activeElement: null as MockElement | null };
        Object.defineProperty(globalThis, 'document', {
            configurable: true,
            value: withMockDomHelpers(documentLike),
        });
        const { view, containerEl } = createView();
        await view.onOpen();

        const textArea = getTextArea(containerEl);
        const askButton = getButtonByText(containerEl, 'Ask');
        const stopButton = getButtonByClass(containerEl, 'cancel-button');
        const transport = getElementByClass(containerEl, 'pa-chat-transport-actions');
        textArea.value = 'first prompt';
        expect(transport.hidden).toBe(false);
        askButton.focus();
        void askButton.click();
        await flushPromises();

        expect(textArea.value).toBe('');
        expect(askButton.hidden).toBe(true);
        expect(stopButton.hidden).toBe(false);
        expect(transport.hidden).toBe(false);
        expect(documentLike.activeElement).toBe(stopButton);
        textArea.value = 'draft after stop';
        stopButton.click();

        expectVisible(askButton, 'send-button-visible', 'send-button-hidden');
        expect(askButton.disabled).toBe(true);
        expect(documentLike.activeElement).toBe(textArea);
        askButton.click();
        expect(streamCalls).toHaveLength(1);

        streamCalls[0].reject(new DOMException('Aborted', 'AbortError'));
        await flushPromises();
        await flushPromises();

        expect(askButton.disabled).toBe(false);
        expect(textArea.value).toBe('draft after stop');
        expect(documentLike.activeElement).toBe(textArea);
    });

    it('disables successful-turn delete while a newer generation is active', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'first prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].onChunk('first answer');
        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();

        let deleteButtons = getButtonsByClass(containerEl, 'delete-message-button');
        expect(deleteButtons).toHaveLength(2);
        expect(deleteButtons.every((button) => !button.disabled)).toBe(true);

        getTextArea(containerEl).value = 'second prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();

        deleteButtons = getButtonsByClass(containerEl, 'delete-message-button');
        expect(deleteButtons).toHaveLength(2);
        expect(deleteButtons.every((button) => button.disabled)).toBe(true);
        deleteButtons[0].click();
        expect(view.chatHistory.map(({ hostProvenance: _provenance, runSourceSelection: _selection, inputLineage: _lineage, ...message }) => message)).toEqual([
            { role: 'user', content: 'first prompt' },
            { role: 'assistant', content: 'first answer' },
        ]);
    });

    it('does not apply enter animation when history messages are redrawn', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'first prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].onChunk('first answer');
        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();

        getTextArea(containerEl).value = 'second prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[1].onChunk('second answer');
        streamCalls[1].resolve();
        await flushPromises();
        await flushPromises();

        expect(getElementsByClass(containerEl, 'llm-message-enter')).toHaveLength(4);
        getButtonsByClass(containerEl, 'delete-message-button')[0].click();
        await flushPromises();
        await flushPromises();

        expect(view.chatHistory.map(({ hostProvenance: _provenance, runSourceSelection: _selection, inputLineage: _lineage, ...message }) => message)).toEqual([
            { role: 'user', content: 'second prompt' },
            { role: 'assistant', content: 'second answer' },
        ]);
        expect(allText(containerEl)).not.toContain('first prompt');
        expect(allText(containerEl)).toContain('second prompt');
        expect(getElementsByClass(containerEl, 'llm-message-enter')).toHaveLength(0);
        const redrawnUserMessage = getElementByClass(containerEl, 'user');
        const redrawnAssistantMessage = getElementByClass(containerEl, 'assistant');
        const redrawnUserRole = getElementByClass(redrawnUserMessage, 'message-role');
        const redrawnAssistantRole = getElementByClass(redrawnAssistantMessage, 'message-role');
        expect(getElementByClass(redrawnUserRole, 'pa-chat-role-identicon-user').tagName).toBe('span');
        expect(getElementByClass(redrawnAssistantRole, 'pa-chat-role-identicon-assistant').tagName).toBe('span');
        expect(redrawnUserMessage.getAttribute('aria-busy')).toBeNull();
        expect(redrawnAssistantMessage.getAttribute('aria-busy')).toBeNull();
    });

    it('restores persisted history with role identicons and only eligible Share Card actions', async () => {
        const restoredUser: ChatMessage = { role: 'user', content: 'restored prompt' };
        const restoredAssistant: ChatMessage = { role: 'assistant', content: 'restored answer' };
        const restoredIneligibleUser: ChatMessage = { role: 'user', content: 'partial prompt' };
        const restoredIneligibleAssistant: ChatMessage = {
            role: 'assistant',
            content: 'partial restored answer',
            shareCardEligible: false,
        };
        const restoredEntry = {
            kind: 'history' as const,
            user: restoredUser,
            assistant: restoredAssistant,
        };
        const restoredIneligibleEntry = {
            kind: 'history' as const,
            user: restoredIneligibleUser,
            assistant: restoredIneligibleAssistant,
        };
        const chatHistoryManager = {
            initialize: jest.fn(async () => undefined),
            isAvailable: jest.fn(() => true),
            getActiveConversationId: jest.fn(async () => 'conv_restored'),
            findConversation: jest.fn(async () => ({
                id: 'conv_restored',
                title: 'Restored',
                createdAt: '2026-01-01T00:00:00.000Z',
                updatedAt: '2026-01-01T00:00:00.000Z',
                turnCount: 2,
                preview: 'restored prompt',
            })),
            getTurns: jest.fn(async () => [
                {
                    conversationId: 'conv_restored',
                    turnIndex: 0,
                    user: { role: 'user' as const, content: 'restored prompt' },
                    assistant: { role: 'assistant' as const, content: 'restored answer' },
                },
                {
                    conversationId: 'conv_restored',
                    turnIndex: 1,
                    user: { role: 'user' as const, content: 'partial prompt' },
                    assistant: {
                        role: 'assistant' as const,
                        content: 'partial restored answer',
                        shareCardEligible: false,
                    },
                },
            ]),
            deserializeTurn: jest.fn((turn: { turnIndex: number }) => (
                turn.turnIndex === 0
                    ? {
                        userMessage: restoredUser,
                        assistantMessage: restoredAssistant,
                        historyEntry: restoredEntry,
                    }
                    : {
                        userMessage: restoredIneligibleUser,
                        assistantMessage: restoredIneligibleAssistant,
                        historyEntry: restoredIneligibleEntry,
                    }
            )),
            setActiveConversationId: jest.fn(async () => undefined),
        };
        const { view, containerEl, app } = createView({
            chatHistoryManager,
            withMarkdownLeaf: true,
        });

        await view.onOpen();
        await flushPromises();
        await flushPromises();

        expect(chatHistoryManager.deserializeTurn).toHaveBeenCalledTimes(2);
        expect(mockResetChatContext).toHaveBeenCalledTimes(1);
        expect(view.chatHistory.map(({ hostProvenance: _provenance, runSourceSelection: _selection, inputLineage: _lineage, ...message }) => message)).toEqual([
            restoredUser,
            restoredAssistant,
            restoredIneligibleUser,
            restoredIneligibleAssistant,
        ]);
        const restoredUserMessage = getElementByClass(containerEl, 'user');
        const restoredAssistantMessages = getElementsByClass(containerEl, 'assistant');
        const restoredAssistantMessage = restoredAssistantMessages[0];
        const restoredIneligibleAssistantMessage = restoredAssistantMessages[1];
        const restoredUserRole = getElementByClass(restoredUserMessage, 'message-role');
        const restoredAssistantRole = getElementByClass(restoredAssistantMessage, 'message-role');
        expect(getElementByClass(restoredUserRole, 'pa-chat-role-identicon-user').tagName).toBe('span');
        expect(getElementByClass(restoredAssistantRole, 'pa-chat-role-identicon-assistant').tagName).toBe('span');
        expect(restoredUserMessage.getAttribute('aria-busy')).toBeNull();
        expect(restoredAssistantMessage.getAttribute('aria-busy')).toBeNull();
        expect(getButtonsByClass(restoredUserMessage, 'share-card-message-button')).toHaveLength(0);
        expect(getButtonsByClass(restoredAssistantMessage, 'share-card-message-button')).toHaveLength(1);
        expect(getButtonsByClass(restoredIneligibleAssistantMessage, 'share-card-message-button')).toHaveLength(0);
        getButtonsByClass(restoredAssistantMessage, 'share-card-message-button')[0].click();
        expect(mockShareCardModalConstructor).toHaveBeenCalledWith(app, {
            content: 'restored answer',
            source: 'chat',
            sourceLabel: 'PA Chat',
            resourceContext: { basePath: '0.unsorted/Dog.md' },
        });
    });

    function createRestoredConversationFixture(turnCount: number, prefix: string) {
        const messages: ChatMessage[] = [];
        const persistedTurns = Array.from({ length: turnCount }, (_, index) => {
            const user = { role: 'user' as const, content: `${prefix} prompt ${index}` };
            const assistant = { role: 'assistant' as const, content: `${prefix} answer ${index}` };
            messages.push(user, assistant);
            return {
                conversationId: `conv_${prefix}`,
                turnIndex: index,
                user,
                assistant,
            };
        });
        const deleteTurn = jest.fn(async (_conversationId: string, _turnIndex: number) => true);
        const manager = {
            initialize: jest.fn(async () => undefined),
            isAvailable: jest.fn(() => true),
            getActiveConversationId: jest.fn(async () => `conv_${prefix}`),
            findConversation: jest.fn(async () => ({
                id: `conv_${prefix}`,
                title: prefix,
                createdAt: '2026-01-01T00:00:00.000Z',
                updatedAt: '2026-01-01T00:00:00.000Z',
                turnCount,
                preview: `${prefix} prompt 0`,
            })),
            getTurns: jest.fn(async () => persistedTurns),
            deserializeTurn: jest.fn((turn: { turnIndex: number }) => ({
                userMessage: messages[turn.turnIndex * 2],
                assistantMessage: messages[turn.turnIndex * 2 + 1],
                historyEntry: {
                    kind: 'history' as const,
                    user: messages[turn.turnIndex * 2],
                    assistant: messages[turn.turnIndex * 2 + 1],
                    ...(turn.turnIndex === 0 ? { activityDetails: [`${prefix} activity`] } : {}),
                },
            })),
            deleteTurn,
            setActiveConversationId: jest.fn(async () => undefined),
        };
        return { manager, messages, deleteTurn };
    }

    it('B-180 keeps unchanged history DOM and Markdown owners while deleting target turns', async () => {
        const { manager, messages, deleteTurn } = createRestoredConversationFixture(10, 'B-180 delete');
        const { view, containerEl } = createView({ chatHistoryManager: manager });
        const nativeRender = MarkdownRenderer.render as unknown as jest.Mock<
            (app: unknown, markdown: string, el: MockElement, sourcePath: string, owner: Component) => void | Promise<void>
        >;
        await view.onOpen();
        await flushPromises();
        await flushPromises();
        for (let index = 0; index < 20 && nativeRender.mock.calls.length < 20; index++) {
            await yieldToRestoreScheduler();
        }
        await flushPromises();

        const originalContentNodes = getElementsByClass(containerEl, 'message-content');
        const ownerTracker = view as unknown as { markdownRenderOwners: Set<Component> };
        const originalOwnerSet = new Set(ownerTracker.markdownRenderOwners);
        const originalCalls = nativeRender.mock.calls as Array<[unknown, string, MockElement, string, Component]>;
        const originalOwnersByContent = new Map(originalCalls.map(([app, markdown, target, sourcePath, owner]) => [markdown, owner]));
        expect(originalContentNodes).toHaveLength(20);
        expect(originalOwnersByContent.size).toBe(20);

        const firstTarget = getElementsByClass(containerEl, 'llm-message')
            .find(element => allText(element).includes('B-180 delete prompt 2'));
        if (!firstTarget) throw new Error('first delete target was not rendered');
        const firstAssistantTarget = getElementsByClass(containerEl, 'llm-message')
            .find(element => allText(element).includes('B-180 delete answer 2'));
        if (!firstAssistantTarget) throw new Error('first assistant delete target was not rendered');
        const targetMenuControls = [firstTarget, firstAssistantTarget].flatMap(message => [
            getElementByClass(message, 'pa-chat-message-menu'),
            getButtonByClass(message, 'message-more-button'),
        ]);
        const teardownTracker = view as unknown as { viewTeardownCallbacks: Set<() => void> };
        const teardownCountBeforeDelete = teardownTracker.viewTeardownCallbacks.size;
        getButtonByClass(firstTarget, 'delete-message-button').click();
        for (let index = 0; index < 4; index++) await flushPromises();

        const afterFirstMessages = messages.filter((_, index) => index < 4 || index > 5);
        let currentContentNodes = getElementsByClass(containerEl, 'message-content');
        expect(currentContentNodes).toHaveLength(18);
        afterFirstMessages.forEach((message, index) => {
            expect(allText(currentContentNodes[index])).toContain(message.content);
            expect(currentContentNodes[index]).toBe(originalContentNodes[messages.indexOf(message)]);
        });
        expect(nativeRender).toHaveBeenCalledTimes(20);
        expect(ownerTracker.markdownRenderOwners).toEqual(new Set(
            afterFirstMessages.map(message => originalOwnersByContent.get(message.content)),
        ));
        expect(teardownTracker.viewTeardownCallbacks.size).toBe(teardownCountBeforeDelete - 2);
        expect(targetMenuControls.every(control => Array.from(control.listeners.values())
            .every(listeners => listeners.length === 0))).toBe(true);
        for (const message of afterFirstMessages) {
            const calls = (nativeRender.mock.calls as Array<[unknown, string, MockElement, string, Component]>)
                .filter(([, markdown]) => markdown === message.content);
            expect(calls).toHaveLength(1);
            expect(calls[0][4]).toBe(originalOwnersByContent.get(message.content));
            expect(originalOwnerSet.has(calls[0][4])).toBe(true);
            expect(ownerTracker.markdownRenderOwners.has(calls[0][4])).toBe(true);
        }

        const secondTarget = getElementsByClass(containerEl, 'llm-message')
            .find(element => allText(element).includes('B-180 delete prompt 4'));
        if (!secondTarget) throw new Error('second delete target was not rendered');
        getButtonByClass(secondTarget, 'delete-message-button').click();
        for (let index = 0; index < 4; index++) await flushPromises();

        currentContentNodes = getElementsByClass(containerEl, 'message-content');
        const afterSecondMessages = messages.filter((_, index) => index < 4
            || (index > 5 && index < 8)
            || index > 9);
        expect(currentContentNodes).toHaveLength(16);
        afterSecondMessages.forEach((message, index) => {
            expect(allText(currentContentNodes[index])).toContain(message.content);
            expect(currentContentNodes[index]).toBe(originalContentNodes[messages.indexOf(message)]);
        });
        expect(nativeRender).toHaveBeenCalledTimes(20);
        expect(ownerTracker.markdownRenderOwners).toEqual(new Set(
            afterSecondMessages.map(message => originalOwnersByContent.get(message.content)),
        ));
        expect(deleteTurn.mock.calls).toEqual([
            ['conv_B-180 delete', 2],
            ['conv_B-180 delete', 4],
        ]);
    });

    it('B-180 removes an invalidated Operations card while retaining unrelated history DOM', async () => {
        const chatHistoryManager = new ChatHistoryManager({
            store: new MemoryChatHistoryStore(),
            generateId: () => 'conv_local_delete',
        });
        const deleteTurn = jest.spyOn(chatHistoryManager, 'deleteTurn');
        const { view, containerEl } = createView({ chatHistoryManager, operationsEnabled: true });
        await view.onOpen();
        const nativeRender = MarkdownRenderer.render as unknown as jest.Mock<
            (app: unknown, markdown: string, el: MockElement, sourcePath: string, owner: Component) => void | Promise<void>
        >;
        const operation: PreparedOperation = {
            id: 'operation_local_delete',
            toolCallId: 'call_local_delete',
            name: 'vault_create',
            input: { path: 'notes/local-delete.md', content: '# Local delete' },
            path: 'notes/local-delete.md',
            expectedBefore: null,
            expectedAfter: '# Local delete',
        };
        const intent: OperationsIntent = {
            id: 'intent_local_delete',
            runId: 'run_local_delete',
            turnId: 'turn_local_delete',
            createdAt: Date.now(),
            expiresAt: Date.now() + 60_000,
            operations: [operation],
            state: 'pending',
        };
        const execution: OperationsExecutionResult = {
            intentId: intent.id,
            state: 'completed',
            operations: [{
                operationId: operation.id,
                toolCallId: operation.toolCallId,
                name: operation.name,
                path: operation.path,
                status: 'succeeded',
                receiptId: 'receipt_local_delete',
            }],
        };

        getTextArea(containerEl).value = 'Save the first result';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        emitCanonical(streamCalls[0], canonicalEvent({
            type: 'agent_start', scope: 'run', turnId: '__run__', runId: intent.runId,
        }));
        emitCanonical(streamCalls[0], canonicalEvent({ type: 'turn_start', turnId: intent.turnId, runId: intent.runId }));
        streamCalls[0].options.onOperationsIntentStaged?.(intent);
        emitOperationsExecution(execution);
        await flushPromises();
        emitCanonical(streamCalls[0], canonicalEvent({
            type: 'message_end',
            turnId: intent.turnId,
            runId: intent.runId,
            message: assistantMessage('operations_local_answer', [{ type: 'text', text: 'Operations answer' }]),
        }));
        emitCanonical(streamCalls[0], canonicalEvent({
            type: 'turn_end', status: 'completed', turnId: intent.turnId, runId: intent.runId,
        }));
        emitCanonical(streamCalls[0], canonicalEvent({
            type: 'agent_end',
            status: 'completed',
            scope: 'run',
            turnId: '__run__',
            runId: intent.runId,
            metadata: { finalTurnId: intent.turnId },
        }));
        streamCalls[0].resolve();
        await waitForTurnCompletion(view);
        await flushPromises();

        const operationsCard = getElementByClass(containerEl, 'pa-operations-request-card');
        expect(allText(operationsCard)).toContain('Updated 1 notes');
        getButtonByText(operationsCard, 'View all changes').click();
        await flushPromises();
        expect(getElementByClass(operationsCard, 'pa-operations-request-card__details').hidden).toBe(false);
        const retainedContentNode = getElementsByClass(containerEl, 'message-content')[1];
        const retainedRenderCall = (nativeRender.mock.calls as Array<[unknown, string, MockElement, string, Component]>)
            .find(([, markdown]) => markdown === 'Operations answer');
        if (!retainedRenderCall) throw new Error('Operations answer was not rendered');
        const retainedOwner = retainedRenderCall[4];
        mockUnmountOperationsDiff.mockClear();

        getTextArea(containerEl).value = 'Ask an ordinary follow-up';
        void getButtonByText(containerEl, 'Ask').click();
        await waitForStreamCallCount(streamCalls, 2);
        streamCalls[1].onChunk('Ordinary answer');
        streamCalls[1].resolve();
        await waitForTurnCompletion(view);
        await flushPromises();

        const nativeRenderCountBeforeDelete = nativeRender.mock.calls.length;
        const deleteButtons = getButtonsByClass(containerEl, 'delete-message-button');
        deleteButtons.at(-1)!.click();
        for (let index = 0; index < 4; index++) await flushPromises();

        expect(view.chatHistory.map(({ role, content }) => ({ role, content }))).toEqual([
            { role: 'user', content: 'Save the first result' },
            { role: 'assistant', content: 'Operations answer' },
        ]);
        expect(getElementsByClass(containerEl, 'message-content')[1]).toBe(retainedContentNode);
        expect(nativeRender).toHaveBeenCalledTimes(nativeRenderCountBeforeDelete);
        expect((view as unknown as { markdownRenderOwners: Set<Component> }).markdownRenderOwners.has(retainedOwner)).toBe(true);
        expect(getElementsByClass(containerEl, 'pa-operations-request-card')).toHaveLength(0);
        expect(mockUnmountOperationsDiff).toHaveBeenCalledTimes(1);
        expect(deleteTurn).toHaveBeenCalledWith('conv_local_delete', 1);
    });

    it('B-180 initializes follow-scroll for a restored conversation and respects a new pause between batches', async () => {
        const createTurns = (conversationId: string, prefix: string, turnCount: number) => Array.from({ length: turnCount }, (_, index) => ({
            conversationId,
            turnIndex: index,
            user: { role: 'user' as const, content: `${prefix} prompt ${index}` },
            assistant: { role: 'assistant' as const, content: `${prefix} answer ${index}` },
        }));
        const conversationA = {
            id: 'conv_scroll_a', title: 'A', createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z', turnCount: 1, preview: 'A prompt',
        };
        const conversationB = {
            id: 'conv_scroll_b', title: 'B', createdAt: '2026-01-02T00:00:00.000Z',
            updatedAt: '2026-01-02T00:00:00.000Z', turnCount: 6, preview: 'B prompt',
        };
        const turnsByConversation = new Map([
            [conversationA.id, createTurns(conversationA.id, 'A', 1)],
            [conversationB.id, createTurns(conversationB.id, 'B', 6)],
        ]);
        const conversations = [conversationA, conversationB];
        let activeConversationId = conversationA.id;
        const chatHistoryManager = {
            initialize: jest.fn(async () => undefined),
            isAvailable: jest.fn(() => true),
            getActiveConversationId: jest.fn(async () => activeConversationId),
            findConversation: jest.fn(async (id: string) => conversations.find(conversation => conversation.id === id)),
            getTurns: jest.fn(async (id: string) => turnsByConversation.get(id)),
            deserializeTurn: jest.fn((turn: { turnIndex: number; user: ChatMessage; assistant: ChatMessage }) => ({
                userMessage: turn.user,
                assistantMessage: turn.assistant,
                historyEntry: { kind: 'history' as const, user: turn.user, assistant: turn.assistant },
            })),
            listConversations: jest.fn(async () => [...conversations]),
            setActiveConversationId: jest.fn(async (id: string) => {
                activeConversationId = id;
            }),
        };
        const { view, containerEl } = createView({ chatHistoryManager });
        await view.onOpen();
        await yieldToRestoreScheduler();
        const nativeRender = MarkdownRenderer.render as unknown as jest.Mock<
            (app: unknown, markdown: string, el: MockElement, sourcePath: string, owner: Component) => void | Promise<void>
        >;
        let restoredBRenderCount = 0;
        const suspendedNativeRenders: Array<() => void> = [];
        jest.spyOn(performance, 'now').mockImplementation(() => 0);
        nativeRender.mockImplementation((_app, markdown, el) => {
            if (!markdown.startsWith('B ')) {
                el.setText(markdown);
                return;
            }
            restoredBRenderCount += 1;
            el.setText(markdown);
            if (restoredBRenderCount <= 5) return;
            return new Promise<void>(resolve => {
                suspendedNativeRenders.push(resolve);
            });
        });

        const responseDiv = getResponseDiv(view);
        responseDiv.scrollHeight = 1200;
        responseDiv.clientHeight = 300;
        responseDiv.scrollTop = 0;
        jest.useFakeTimers({ doNotFake: ['setImmediate'] });
        responseDiv.dispatchEvent('touchstart');
        responseDiv.dispatchEvent('scroll');
        jest.advanceTimersByTime(510);
        jest.useRealTimers();

        const opened: Modal[] = [];
        const open = jest.spyOn(Modal.prototype, 'open').mockImplementation(function (this: Modal) {
            opened.push(this);
        });
        try {
            getButtonByText(containerEl, 'History').click();
            for (let index = 0; index < 8 && opened.length === 0; index++) await flushPromises();
            const picker = opened[0] as ChatHistoryPickerModal;
            (picker as unknown as { contentEl: MockElement }).contentEl = new MockElement('div');
            picker.onOpen();
            getElementsByClass((picker as unknown as { contentEl: MockElement }).contentEl, 'pa-chat-history-open')
                .find(button => allText(button).includes('B prompt'))!.click();
            for (let index = 0; index < 8 && restoredBRenderCount === 0; index++) await flushPromises();
            expect(restoredBRenderCount).toBeGreaterThan(0);
        } finally {
            open.mockRestore();
        }

        responseDiv.scrollHeight = 2000;
        responseDiv.clientHeight = 300;
        const renderedBMessages = () => getElementsByClass(containerEl, 'message-content')
            .filter(element => allText(element).startsWith('B '));
        expect(renderedBMessages().length).toBeGreaterThan(0);
        expect(renderedBMessages().length).toBeLessThan(12);
        const scrollCallsAtRestoreStart = responseDiv.scrollToCalls.length;
        runAnimationFrames();
        expect(responseDiv.scrollToCalls.length).toBeGreaterThan(scrollCallsAtRestoreStart);
        expect(responseDiv.scrollToCalls.at(-1)).toEqual({ top: 1700, behavior: 'auto' });

        for (let index = 0; index < 20 && suspendedNativeRenders.length === 0; index++) {
            await yieldToRestoreScheduler();
        }
        expect(suspendedNativeRenders.length).toBeGreaterThan(0);
        expect(renderedBMessages().length).toBeLessThan(12);

        responseDiv.scrollTop = 0;
        responseDiv.dispatchEvent('touchstart');
        responseDiv.dispatchEvent('scroll');
        const scrollCallsAfterNewPause = responseDiv.scrollToCalls.length;
        for (const resolveNativeRender of suspendedNativeRenders.splice(0)) resolveNativeRender();
        for (let index = 0; index < 20 && renderedBMessages().length < 12; index++) {
            for (const resolveNativeRender of suspendedNativeRenders.splice(0)) resolveNativeRender();
            await yieldToRestoreScheduler();
        }
        expect(renderedBMessages()).toHaveLength(12);
        expect(responseDiv.scrollToCalls).toHaveLength(scrollCallsAfterNewPause);
    });

    it('B-180 restores complete data while one slow native render leaves later text usable', async () => {
        const { manager, messages } = createRestoredConversationFixture(4, 'B-180 slow');
        const { view, containerEl } = createView({ chatHistoryManager: manager });
        const nativeRender = MarkdownRenderer.render as unknown as jest.Mock<
            (app: unknown, markdown: string, el: MockElement, sourcePath: string, owner: Component) => void | Promise<void>
        >;
        let nativeCallCount = 0;
        let resolveFirstStarted!: () => void;
        const firstStarted = new Promise<void>(resolve => { resolveFirstStarted = resolve; });
        let resolveFirstNative!: () => void;
        const firstNative = new Promise<void>(resolve => { resolveFirstNative = resolve; });
        nativeRender.mockImplementation((_app, markdown, el) => {
            nativeCallCount += 1;
            if (nativeCallCount === 1) {
                el.setText(markdown);
                resolveFirstStarted();
                return firstNative;
            }
            el.setText(markdown);
        });

        await view.onOpen();
        await flushPromises();
        await yieldToRestoreScheduler();
        await firstStarted;
        for (let index = 0; index < 8 && nativeCallCount < messages.length; index++) {
            await yieldToRestoreScheduler();
        }
        await flushPromises();
        await flushPromises();

        expect(nativeCallCount).toBeGreaterThan(1);
        expect(view.chatHistory).toEqual(messages);
        let contentTexts = getElementsByClass(containerEl, 'message-content').map(allText);
        expect(contentTexts.some(text => text.includes(messages[2].content))).toBe(true);
        expect(contentTexts[0]).not.toContain(messages[0].content);

        getTextArea(containerEl).value = 'B-180 live during slow restore';
        void getButtonByText(containerEl, 'Ask').click();
        await waitForStreamCallCount(streamCalls, 1);
        const liveUserDuringRestore = getElementsByClass(containerEl, 'llm-message')
            .find(element => allText(element).includes('B-180 live during slow restore'));
        if (!liveUserDuringRestore) throw new Error('live message during restore was not rendered');
        const restoreBoundary = getElementByClass(getResponseDiv(view), 'pa-chat-history-boundary');
        expect(getResponseDiv(view).children.indexOf(liveUserDuringRestore))
            .toBeGreaterThan(getResponseDiv(view).children.indexOf(restoreBoundary));

        resolveFirstNative();
        for (let index = 0; index < 12 && nativeCallCount < messages.length; index++) {
            await yieldToRestoreScheduler();
        }
        await flushPromises();
        await flushPromises();
        runAnimationFrames();
        await flushPromises();

        contentTexts = getElementsByClass(containerEl, 'message-content').map(allText);
        const positions = messages.map(message => contentTexts.findIndex(text => text.includes(message.content)));
        expect(positions.every(position => position >= 0)).toBe(true);
        expect([...positions].sort((left, right) => left - right)).toEqual(positions);
        const responseChildren = getResponseDiv(view).children;
        const firstUser = getElementsByClass(containerEl, 'llm-message')
            .find(element => allText(element).includes(messages[0].content));
        const thinkingStatus = getElementByClass(containerEl, 'thinking-status');
        const firstAssistant = getElementsByClass(containerEl, 'llm-message')
            .find(element => allText(element).includes(messages[1].content));
        const lastHistoryAssistant = getElementsByClass(containerEl, 'llm-message')
            .find(element => allText(element).includes(messages.at(-1)!.content));
        if (!firstUser || !firstAssistant || !lastHistoryAssistant) throw new Error('ordered history nodes were not rendered');
        expect(responseChildren.indexOf(firstUser)).toBeLessThan(responseChildren.indexOf(thinkingStatus));
        expect(responseChildren.indexOf(thinkingStatus)).toBeLessThan(responseChildren.indexOf(firstAssistant));
        expect(responseChildren.indexOf(lastHistoryAssistant)).toBeLessThan(responseChildren.indexOf(liveUserDuringRestore));
    });

    it('B-180 batches restored display and keeps the restore-time source path across a note switch', async () => {
        const { manager, messages } = createRestoredConversationFixture(10, 'B-180 batch');
        const { view, containerEl, app } = createView({
            chatHistoryManager: manager,
            withMarkdownLeaf: true,
        });
        const restoredSourcePath = '0.unsorted/Dog.md';
        const switchedSourcePath = 'switched/Active.md';
        const nativeRender = MarkdownRenderer.render as unknown as jest.Mock<
            (app: unknown, markdown: string, el: MockElement, sourcePath: string, owner: Component) => void | Promise<void>
        >;
        let logicalNow = 0;
        let nativeCallCount = 0;
        let resolveFirstBatch!: (count: number) => void;
        const firstBatch = new Promise<number>(resolve => { resolveFirstBatch = resolve; });
        const performanceNow = jest.spyOn(performance, 'now').mockImplementation(() => logicalNow);
        nativeRender.mockImplementation((_app, markdown, el) => {
            nativeCallCount += 1;
            logicalNow += 3;
            if (nativeCallCount === 1) {
                queueMicrotask(() => resolveFirstBatch(nativeCallCount));
            }
            el.setText(markdown);
        });

        try {
            await view.onOpen();
            await yieldToRestoreScheduler();
            const firstBatchCount = await firstBatch;
            const switchCount = nativeCallCount;

            expect(firstBatchCount).toBeGreaterThan(0);
            expect(firstBatchCount).toBeLessThan(messages.length);
            expect(switchCount).toBeGreaterThan(0);
            expect(switchCount).toBeLessThan(messages.length);
            expect(view.chatHistory).toEqual(messages);

            app.workspace.getActiveFile.mockImplementation(() => ({
                path: switchedSourcePath,
                basename: 'Active',
                extension: 'md',
            }));
            for (let index = 0; index < 20 && nativeCallCount < messages.length; index++) {
                await yieldToRestoreScheduler();
            }
            await flushPromises();
            runAnimationFrames();
            await flushPromises();

            expect(nativeCallCount).toBe(messages.length);
            const calls = nativeRender.mock.calls as Array<[unknown, string, MockElement, string, Component]>;
            const callsAfterSwitch = calls.slice(switchCount);
            expect(callsAfterSwitch.length).toBeGreaterThan(0);
            expect(calls.map(([, , , sourcePath]) => sourcePath))
                .toEqual(Array.from({ length: messages.length }, () => restoredSourcePath));
            const contentTexts = getElementsByClass(containerEl, 'message-content').map(allText);
            const positions = messages.map(message => contentTexts.findIndex(text => text.includes(message.content)));
            expect(positions.every(position => position >= 0)).toBe(true);
            expect([...positions].sort((left, right) => left - right)).toEqual(positions);

            const finalAssistant = getElementsByClass(containerEl, 'assistant').at(-1);
            if (!finalAssistant) throw new Error('final restored assistant was not rendered');
            getButtonByClass(finalAssistant, 'share-card-message-button').click();
            await flushPromises();
            expect(mockShareCardModalConstructor).toHaveBeenLastCalledWith(app, expect.objectContaining({
                resourceContext: { basePath: restoredSourcePath },
            }));
        } finally {
            performanceNow.mockRestore();
        }
    });

    it('B-180 delays image cards until their restored message target is ready with one load', async () => {
        const { manager, messages } = createRestoredConversationFixture(10, 'B-180 image');
        messages[18] = {
            ...messages[18],
            hostProvenance: { version: 1, messageId: 'b180-image-message', kind: 'ordinary_user_statement' },
        };
        const task = {
            schemaVersion: 1,
            taskId: 'b180_image_task',
            operationId: 'b180_image_operation',
            conversationId: 'conv_B-180 image',
            stableMessageId: 'b180-image-message',
            createdAt: '2026-10-18T00:00:00.000Z',
            updatedAt: '2026-10-18T00:00:00.000Z',
            revision: 1,
            request: {
                userPrompt: 'draw',
                submittedPrompt: 'draw',
                operation: 'generate',
                model: 'wan2.7-image',
                count: 1,
                inputRefs: [],
            },
            connection: {
                mode: 'inherit-chat',
                endpointIdentity: 'https://example.invalid',
                credentialSlot: 'chat',
                revision: 0,
            },
            state: 'running',
            outputs: [],
        } as ImageGenerationTask;
        const list = jest.fn(async (_conversationId: string) => [task]);
        let notifyImageTask: ((updated: ImageGenerationTask) => void) | undefined;
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        const target = getChatNotificationTarget(plugin);
        Object.assign(plugin, {
            imageGenerationService: {
                list,
                subscribe: (listener: (updated: ImageGenerationTask) => void) => {
                    notifyImageTask = listener;
                    return () => { notifyImageTask = undefined; };
                },
            },
        });
        const nativeRender = MarkdownRenderer.render as unknown as jest.Mock<
            (app: unknown, markdown: string, el: MockElement) => void | Promise<void>
        >;
        let logicalNow = 0;
        let nativeCallCount = 0;
        const performanceNow = jest.spyOn(performance, 'now').mockImplementation(() => logicalNow);
        nativeRender.mockImplementation((_app, markdown, el) => {
            nativeCallCount += 1;
            logicalNow += 3;
            el.setText(markdown);
        });

        try {
            await view.onOpen();
            await flushPromises();

            await runOneRestoreBoundary();

            expect(nativeCallCount).toBeGreaterThan(0);
            expect(nativeCallCount).toBeLessThan(messages.length);
            expect(list).not.toHaveBeenCalled();
            expect(getElementsByClass(containerEl, 'pa-chat-image-task-card-root')).toHaveLength(0);

            if (!notifyImageTask) throw new Error('image task subscription was not registered');
            notifyImageTask(task);
            await flushPromises();
            expect(list).not.toHaveBeenCalled();
            expect(getElementsByClass(containerEl, 'pa-chat-image-task-card-root')).toHaveLength(0);

            for (let index = 0; index < 20 && nativeCallCount < messages.length; index++) {
                await yieldToRestoreScheduler();
            }
            await flushPromises();
            await flushPromises();
            runAnimationFrames();
            await flushPromises();

            expect(nativeCallCount).toBe(messages.length);
            expect(list).toHaveBeenCalledTimes(1);
            expect(list).toHaveBeenCalledWith('conv_B-180 image');
            const cards = getElementsByClass(containerEl, 'pa-chat-image-task-card-root');
            expect(cards).toHaveLength(1);
            expect(cards[0].parentElement?.classList.contains('assistant')).toBe(true);
            const details = getElementByClass(cards[0].parentElement!, 'pa-chat-image-response-details');
            details.open = true;
            details.dispatchEvent('toggle');
            await flushPromises();
            expect(allText(cards[0].parentElement!)).toContain(messages[19].content);
        } finally {
            performanceNow.mockRestore();
        }
    });

    it('B-180 restores remaining image cards after deleting the last pending target', async () => {
        const { manager, messages, deleteTurn } = createRestoredConversationFixture(10, 'B-180 image delete');
        for (const [index, messageId] of [[0, 'b180-image-early'], [18, 'b180-image-late']] as const) {
            messages[index] = {
                ...messages[index],
                hostProvenance: { version: 1, messageId, kind: 'ordinary_user_statement' },
            };
        }
        const makeTask = (taskId: string, stableMessageId: string, createdAt: string) => ({
            schemaVersion: 1,
            taskId,
            operationId: `${taskId}_operation`,
            conversationId: 'conv_B-180 image delete',
            stableMessageId,
            createdAt,
            updatedAt: createdAt,
            revision: 1,
            request: {
                userPrompt: 'draw',
                submittedPrompt: 'draw',
                operation: 'generate',
                model: 'wan2.7-image',
                count: 1,
                inputRefs: [],
            },
            connection: {
                mode: 'inherit-chat',
                endpointIdentity: 'https://example.invalid',
                credentialSlot: 'chat',
                revision: 0,
            },
            state: 'running',
            outputs: [],
        } as ImageGenerationTask);
        const lateTask = makeTask('b180_late_task', 'b180-image-late', '2026-10-18T00:00:01.000Z');
        const earlyTask = makeTask('b180_early_task', 'b180-image-early', '2026-10-18T00:00:00.000Z');
        const list = jest.fn(async (_conversationId: string) => [lateTask, earlyTask]);
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        Object.assign(plugin, {
            imageGenerationService: {
                list,
                subscribe: () => () => undefined,
            },
        });
        const nativeRender = MarkdownRenderer.render as unknown as jest.Mock<
            (app: unknown, markdown: string, el: MockElement) => void | Promise<void>
        >;
        let logicalNow = 0;
        let nativeCallCount = 0;
        const performanceNow = jest.spyOn(performance, 'now').mockImplementation(() => logicalNow);
        nativeRender.mockImplementation((_app, markdown, el) => {
            nativeCallCount += 1;
            logicalNow += markdown === messages[18].content ? 9 : 3;
            el.setText(markdown);
        });

        try {
            await view.onOpen();
            await flushPromises();
            for (let index = 0; index < 10; index++) {
                await runOneRestoreBoundary();
                const lateUserVisible = getElementsByClass(containerEl, 'llm-message')
                    .some(element => allText(element).includes(messages[18].content));
                const lateAssistantVisible = getElementsByClass(containerEl, 'llm-message')
                    .some(element => allText(element).includes(messages[19].content));
                if (lateUserVisible && !lateAssistantVisible) break;
            }

            expect(nativeCallCount).toBeGreaterThan(0);
            expect(nativeCallCount).toBeLessThan(messages.length);
            expect(getElementsByClass(containerEl, 'llm-message')
                .some(element => allText(element).includes(messages[18].content))).toBe(true);
            expect(getElementsByClass(containerEl, 'llm-message')
                .some(element => allText(element).includes(messages[19].content))).toBe(false);
            expect(list).not.toHaveBeenCalled();
            expect(getElementsByClass(containerEl, 'pa-chat-image-task-card-root')).toHaveLength(0);

            const lateUser = getElementsByClass(containerEl, 'llm-message')
                .find(element => allText(element).includes(messages[18].content));
            if (!lateUser) throw new Error('late image target user was not rendered');
            getButtonByClass(lateUser, 'delete-message-button').click();
            for (let index = 0; index < 4; index++) await flushPromises();

            expect(deleteTurn).toHaveBeenCalledWith('conv_B-180 image delete', 9);
            expect(list).toHaveBeenCalledTimes(1);
            expect(list).toHaveBeenCalledWith('conv_B-180 image delete');
            const cards = getElementsByClass(containerEl, 'pa-chat-image-task-card-root');
            expect(cards).toHaveLength(1);
            expect(cards[0].getAttribute('data-task-id')).toBe('b180_early_task');
            expect(allText(cards[0].parentElement!)).toContain(messages[1].content);
            expect(allText(containerEl)).not.toContain(messages[18].content);
            expect(allText(containerEl)).not.toContain(messages[19].content);
        } finally {
            performanceNow.mockRestore();
        }
    });

    it('refreshes role identicon shapes when starting a new chat', async () => {
        const originalCrypto = globalThis.crypto;
        let generatedIdentity = 0;
        const randomUUID = jest.fn(() => `identity-${++generatedIdentity}`);
        Object.defineProperty(globalThis, 'crypto', {
            configurable: true,
            value: { randomUUID },
        });

        try {
            const { view, containerEl, plugin } = createView();
            const target = getChatNotificationTarget(plugin);
            await view.onOpen();

            getTextArea(containerEl).value = 'first prompt';
            void getButtonByText(containerEl, 'Ask').click();
            await flushPromises();
            streamCalls[0].onChunk('first answer');
            streamCalls[0].resolve();
            await flushPromises();
            await flushPromises();
            const firstAssistantShape = getRoleIdenticonShapeSignature(containerEl, 'pa-chat-role-identicon-assistant');
            expect(target.notify('Old conversation notice', 12000)).toBe(true);

            getButtonByText(containerEl, 'New Chat').click();
            await flushPromises();
            expect(visibleChatNotificationByText(containerEl, 'Old conversation notice')).toHaveLength(0);
            expect(visibleChatNotificationByText(containerEl, 'Started a new chat')).not.toHaveLength(0);
            getTextArea(containerEl).value = 'second prompt';
            void getButtonByText(containerEl, 'Ask').click();
            await flushPromises();
            streamCalls[1].onChunk('second answer');
            streamCalls[1].resolve();
            await flushPromises();
            await flushPromises();
            const secondAssistantShape = getRoleIdenticonShapeSignature(containerEl, 'pa-chat-role-identicon-assistant');

            expect(firstAssistantShape).not.toBe(secondAssistantShape);
            expect(view.chatHistory.map(({ hostProvenance: _provenance, runSourceSelection: _selection, inputLineage: _lineage, ...message }) => message)).toEqual([
                { role: 'user', content: 'second prompt' },
                { role: 'assistant', content: 'second answer' },
            ]);
        } finally {
            Object.defineProperty(globalThis, 'crypto', {
                configurable: true,
                value: originalCrypto,
            });
        }
    });

    it('ignores stale clear and delete confirmations after the view session changes', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'first prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].onChunk('first answer');
        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();

        getButtonsByClass(containerEl, 'delete-message-button')[0].click();
        await view.onClose();
        await flushPromises();
        expect(view.chatHistory.map(({ hostProvenance: _provenance, runSourceSelection: _selection, inputLineage: _lineage, ...message }) => message)).toEqual([
            { role: 'user', content: 'first prompt' },
            { role: 'assistant', content: 'first answer' },
        ]);

        getButtonByText(containerEl, 'Clear Chat').click();
        await view.onClose();
        await flushPromises();
        expect(view.chatHistory.map(({ hostProvenance: _provenance, runSourceSelection: _selection, inputLineage: _lineage, ...message }) => message)).toEqual([
            { role: 'user', content: 'first prompt' },
            { role: 'assistant', content: 'first answer' },
        ]);
    });

    it('brackets clear-current deletion with a local image delivery boundary', async () => {
        const store = new MemoryChatHistoryStore();
        let nextConversationId = 0;
        const manager = new ChatHistoryManager({ store,
            generateId: () => `clear-image-${++nextConversationId}` });
        const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
        const target = getChatNotificationTarget(plugin);
        const boundary = { confirmConversationDeleted: jest.fn(), abandonConversationDeletion: jest.fn() };
        const beginConversationDeletionBoundary = jest.fn((_conversationId: string) => boundary);
        Object.assign(plugin, { imageGenerationService: {
            list: async () => [],
            subscribe: () => () => undefined,
            clearContextPersistence: jest.fn(),
            beginConversationDeletionBoundary,
        } });
        await view.onOpen();

        view.prefillComposer('first ordinary chat');
        getButtonByText(containerEl, 'Ask').click();
        await waitForStreamCallCount(streamCalls, 1);
        streamCalls[0].resolve();
        await waitForTurnCompletion(view);
        getButtonByText(containerEl, 'New Chat').click();
        await flushPromises();
        await flushPromises();
        view.prefillComposer('ordinary continuation');
        getButtonByText(containerEl, 'Ask').click();
        await waitForStreamCallCount(streamCalls, 2);
        streamCalls[1].resolve();
        await waitForTurnCompletion(view);
        expect(beginConversationDeletionBoundary).not.toHaveBeenCalled();

        const conversationId = (view as unknown as { conversationPersistence: ConversationPersistence })
            .conversationPersistence.activeConversationId;
        if (!conversationId) throw new Error('Clear boundary test conversation was not persisted');
        expect(target.notify('Old conversation notice', 12000)).toBe(true);
        await getButtonByText(containerEl, 'Clear Chat').click() as unknown as Promise<void>;
        expect(beginConversationDeletionBoundary).toHaveBeenCalledTimes(1);
        expect(beginConversationDeletionBoundary).toHaveBeenCalledWith(conversationId);
        expect(boundary.confirmConversationDeleted).toHaveBeenCalledTimes(1);
        expect(boundary.abandonConversationDeletion).not.toHaveBeenCalled();
        expect(visibleChatNotificationByText(containerEl, 'Old conversation notice')).toHaveLength(0);
        expect(visibleChatNotificationByText(containerEl, 'Current chat cleared')).not.toHaveLength(0);
        view.prefillComposer('second clear image');
        getButtonByText(containerEl, 'Ask').click();
        await waitForStreamCallCount(streamCalls, 3);
        streamCalls[2].resolve();
        await waitForTurnCompletion(view);
        jest.spyOn(manager, 'deleteConversation')
            .mockRejectedValueOnce(new Error('disk unavailable'));
        await expect(getButtonByText(containerEl, 'Clear Chat').click() as unknown as Promise<void>)
            .rejects.toThrow('disk unavailable');
        expect(beginConversationDeletionBoundary).toHaveBeenCalledTimes(2);
        expect(boundary.confirmConversationDeleted).toHaveBeenCalledTimes(1);
        expect(boundary.abandonConversationDeletion).toHaveBeenCalledTimes(1);
    });

    it('brackets history deletion with a local image delivery boundary', async () => {
        const store = new MemoryChatHistoryStore();
        let nextConversationId = 0;
        const manager = new ChatHistoryManager({ store,
            generateId: () => `history-image-${++nextConversationId}` });
        const first = createView({ chatHistoryManager: manager });
        const { view, plugin, containerEl } = first;
        const boundary = { confirmConversationDeleted: jest.fn(), abandonConversationDeletion: jest.fn() };
        const beginConversationDeletionBoundary = jest.fn((_conversationId: string) => boundary);
        Object.assign(plugin, { imageGenerationService: {
            list: async () => [],
            subscribe: () => () => undefined,
            clearContextPersistence: jest.fn(),
            beginConversationDeletionBoundary,
        } });
        await view.onOpen();
        view.prefillComposer('history image');
        getButtonByText(containerEl, 'Ask').click();
        await waitForStreamCallCount(streamCalls, 1);
        streamCalls[0].resolve();
        await waitForTurnCompletion(view);
        const conversationId = (view as unknown as { conversationPersistence: ConversationPersistence })
            .conversationPersistence.activeConversationId;
        if (!conversationId) throw new Error('History boundary test conversation was not persisted');
        const sibling = siblingView(first);
        await sibling.view.onOpen();
        for (let i = 0; i < 4; i++) await flushPromises();
        expect(sibling.view.chatHistory).toHaveLength(2);

        const documentLike = { activeElement: null as MockElement | null,
            addEventListener: jest.fn(), removeEventListener: jest.fn() };
        Object.defineProperty(globalThis, 'document', { configurable: true, value: withMockDomHelpers(documentLike) });
        const opened: Modal[] = [];
        const open = jest.spyOn(Modal.prototype, 'open').mockImplementation(function (this: Modal) {
            opened.push(this);
        });
        try {
            getButtonByText(containerEl, 'History').click();
            await flushPromises();
            const picker = opened[0] as ChatHistoryPickerModal;
            (picker as unknown as { contentEl: MockElement }).contentEl = new MockElement('div');
            picker.onOpen();
            Object.defineProperty(globalThis, 'document', { configurable: true, value: withMockDomHelpers({}) });
            getElementsByClass((picker as unknown as { contentEl: MockElement }).contentEl,
                'pa-chat-history-delete')[0].click();
            await flushPromises();
            await flushPromises();
        } finally {
            open.mockRestore();
        }

        expect(beginConversationDeletionBoundary).toHaveBeenCalledTimes(1);
        expect(beginConversationDeletionBoundary).toHaveBeenCalledWith(conversationId);
        expect(boundary.confirmConversationDeleted).toHaveBeenCalledTimes(1);
        expect(boundary.abandonConversationDeletion).not.toHaveBeenCalled();

        expect(view.chatHistory).toEqual([]);
        expect(allText(getResponseDiv(view))).not.toContain('history image');
        expect(sibling.view.chatHistory).toEqual([]);
        expect(sibling.view.getState().conversationId).toBeNull();
        getTextArea(sibling.containerEl).value = 'New independent draft';
        await sibling.view.onClose();
        expect(first.app.loadLocalStorage(UI_RECOVERY_KEY)).toEqual(expect.objectContaining({ slots:
            expect.arrayContaining([expect.objectContaining({ conversationId: null,
                draft: expect.objectContaining({ text: 'New independent draft' }) })]) }));
        view.prefillComposer('second history image');
        getButtonByText(containerEl, 'Ask').click();
        await waitForStreamCallCount(streamCalls, 2);
        expect(streamCalls[1].chatHistory).toEqual([]);
        streamCalls[1].resolve();
        await waitForTurnCompletion(view);
        Object.defineProperty(globalThis, 'document', { configurable: true, value: withMockDomHelpers(documentLike) });
        const secondOpened: Modal[] = [];
        const secondOpen = jest.spyOn(Modal.prototype, 'open').mockImplementation(function (this: Modal) {
            secondOpened.push(this);
        });
        jest.spyOn(manager, 'deleteConversation').mockRejectedValueOnce(new Error('disk unavailable'));
        try {
            getButtonByText(containerEl, 'History').click();
            await flushPromises();
            const picker = secondOpened[0] as ChatHistoryPickerModal;
            (picker as unknown as { contentEl: MockElement }).contentEl = new MockElement('div');
            picker.onOpen();
            Object.defineProperty(globalThis, 'document', { configurable: true, value: withMockDomHelpers({}) });
            getElementsByClass((picker as unknown as { contentEl: MockElement }).contentEl,
                'pa-chat-history-delete')[0].click();
            await flushPromises();
            await flushPromises();
        } finally {
            secondOpen.mockRestore();
        }

        expect(beginConversationDeletionBoundary).toHaveBeenCalledTimes(2);
        expect(boundary.confirmConversationDeleted).toHaveBeenCalledTimes(1);
        expect(boundary.abandonConversationDeletion).toHaveBeenCalledTimes(1);
    });

    it.each(['confirm', 'cancel', 'close'] as const)('resolves the actual confirmation modal once on %s', (choice) => {
        const buttons = new Map<string, () => void>();
        const addButton = jest.spyOn(Setting.prototype, 'addButton').mockImplementation(function (this: Setting, callback) {
            let label = '';
            const button = {
                setButtonText(text: string) { label = text; return button; },
                setCta() { return button; },
                setWarning() { return button; },
                onClick(click: () => void) { buttons.set(label, click); return button; },
            };
            callback(button as unknown as Parameters<typeof callback>[0]);
            return this;
        });
        const { app } = createView();
        const resolved = jest.fn();
        const modal = new ChatConfirmationModal({ app: app as never }, {
            title: 'Confirm action', message: 'Confirmation test', confirmText: 'Confirm',
            ...(choice === 'cancel' ? {} : { cancelText: 'Keep current chat' }),
            danger: choice === 'confirm',
        }, resolved);
        const modalLike = modal as unknown as { modalEl: MockElement; contentEl: MockElement; onOpen: () => void };
        modalLike.modalEl = new MockElement('div');
        modalLike.contentEl = new MockElement('div');
        const close = jest.spyOn(modal, 'close').mockImplementation(() => modal.onClose());
        try {
            modalLike.onOpen();
            expect(modalLike.modalEl.classList.contains('pa-chat-confirmation-modal-shell')).toBe(true);
            expect(modalLike.contentEl.classList.contains('pa-chat-confirmation-modal')).toBe(true);
            expect(buttons.has(choice === 'cancel' ? 'Cancel' : 'Keep current chat')).toBe(true);
            if (choice === 'close') modal.onClose();
            else buttons.get(choice === 'confirm' ? 'Confirm' : 'Cancel')!();
            modal.onClose();
            expect(resolved).toHaveBeenCalledTimes(1);
            expect(resolved).toHaveBeenCalledWith(choice === 'confirm');
        } finally {
            close.mockRestore();
            addButton.mockRestore();
        }
    });

    it('keeps terminal retry rows intact when a newer generation is active', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'fragile prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].reject(new Error('network failed'));
        await flushPromises();
        await flushPromises();

        const retryButton = getButtonByClass(containerEl, 'retry-message-button');
        const deleteButton = getButtonByClass(containerEl, 'delete-message-button');
        expect(retryButton.textContent).not.toContain('Retry');
        expect(retryButton.getAttribute('aria-label')).toBe('Retry message');
        expect(retryButton.getAttribute('title')).toBe('Retry message');
        expect(retryButton.disabled).toBe(false);
        expect(deleteButton.disabled).toBe(false);
        getTextArea(containerEl).value = 'new prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();

        expect(retryButton.disabled).toBe(true);
        expect(deleteButton.disabled).toBe(true);
        retryButton.click();
        deleteButton.click();
        await flushPromises();

        expect(streamCalls).toHaveLength(2);
        expect(allText(containerEl)).toContain('fragile prompt');
        expect(allText(containerEl)).toContain('The answer did not finish.');
    });

    it('keeps UI-only failed turns visible when later successful turns redraw the timeline', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'fragile prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].reject(new Error('network failed'));
        await flushPromises();
        await flushPromises();

        getTextArea(containerEl).value = 'later prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[1].onChunk('later answer');
        streamCalls[1].resolve();
        await flushPromises();
        await flushPromises();

        expect(view.chatHistory.map(({ hostProvenance: _provenance, runSourceSelection: _selection, inputLineage: _lineage, ...message }) => message)).toEqual([
            { role: 'user', content: 'later prompt' },
            { role: 'assistant', content: 'later answer' },
        ]);
        expect(allText(containerEl)).toContain('fragile prompt');
        expect(allText(containerEl)).toContain('The answer did not finish.');
        expect(allText(containerEl)).toContain('later prompt');
        expect(allText(containerEl)).toContain('later answer');
        expect(getButtonByClass(containerEl, 'retry-message-button').disabled).toBe(false);
    });

    it('keeps UI-only failed turns visible when a successful history pair is deleted', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'fragile prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].reject(new Error('network failed'));
        await flushPromises();
        await flushPromises();

        getTextArea(containerEl).value = 'later prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[1].onChunk('later answer');
        streamCalls[1].resolve();
        await flushPromises();
        await flushPromises();

        const deleteButtons = getButtonsByClass(containerEl, 'delete-message-button');
        expect(deleteButtons).toHaveLength(3);
        deleteButtons[2].click();
        await flushPromises();

        expect(view.chatHistory).toEqual([]);
        expect(allText(containerEl)).toContain('fragile prompt');
        expect(allText(containerEl)).toContain('The answer did not finish.');
        expect(allText(containerEl)).not.toContain('later prompt');
        expect(allText(containerEl)).not.toContain('later answer');
    });

    it('restores the empty state after deleting the only terminal turn', async () => {
        const { view, containerEl } = createView({ withMarkdownLeaf: true });
        await view.onOpen();

        getTextArea(containerEl).value = 'fragile prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].reject(new Error('network failed'));
        await flushPromises();
        await flushPromises();

        expect(allText(containerEl)).toContain('The answer did not finish.');
        getButtonByClass(containerEl, 'delete-message-button').click();
        await flushPromises();
        await flushPromises();

        expect(view.chatHistory).toEqual([]);
        expect(allText(containerEl)).toContain('Ask about your notes');
        expect(getButtonByText(containerEl, 'Summarize current note').disabled).toBe(false);
    });

    it.each(['complete', 'cancel'] as const)('coalesces microtask-ready canonical text with fast rendering and preserves %s content', async outcome => {
        const { view, containerEl } = createView();
        const renderedMarkdown: string[] = [];
        // The renderer is immediately ready. The producer uses the same
        // ready-chunk cooperative boundary as PaAgentLoop.
        (MarkdownRenderer.render as unknown as jest.Mock<(app: unknown, markdown: string, el: MockElement) => void | Promise<void>>)
            .mockImplementation((_app, markdown, el) => {
                renderedMarkdown.push(markdown);
                el.setText(markdown);
            });
        let stopTimer: ReturnType<typeof setTimeout> | undefined;
        try {
            await view.onOpen();
            const prompt = 'ready text burst';
            getTextArea(containerEl).value = prompt;
            void getButtonByText(containerEl, 'Ask').click();
            await flushPromises();
            const call = streamCalls[0];
            // A completed tool phase can leave a blank message before the
            // first answer text. It must still get the immediate first render.
            call.onChunk('');
            await flushPromises();
            emitCanonical(call, canonicalEvent({ type: 'agent_start' }));
            emitCanonical(call, canonicalEvent({ type: 'turn_start' }));
            emitCanonical(call, canonicalEvent({ type: 'message_start', message: assistantMessage('ready-assistant', []) }));
            const fragments = Array.from({ length: 4096 }, (_, index) => `${String(index).padStart(4, '0')}${'x'.repeat(25)}\n`);
            const received: string[] = [];
            const work = createCooperativeTask(call.signal);
            let sliceCount = 0;
            try {
                for (const text of fragments) {
                    if (await work.checkpoint()) sliceCount += 1;
                    received.push(text);
                    emitCanonical(call, canonicalEvent({ type: 'message_update', messageId: 'ready-assistant',
                        update: { kind: 'text_delta', text } }));
                    if (received.length === 1) {
                        expect(renderedMarkdown).toEqual([prompt, '', text]);
                        if (outcome === 'cancel') stopTimer = setTimeout(() => getButtonByClass(containerEl, 'cancel-button').click(), 0);
                    }
                }
            } catch (error) {
                if (outcome !== 'cancel') throw error;
                expect(error).toMatchObject({ name: 'AbortError' });
            }
            const content = received.join('');
            if (outcome === 'complete') {
                expect(received).toHaveLength(4096);
                expect(content).toHaveLength(122880);
                emitCanonical(call, canonicalEvent({ type: 'message_end',
                    message: assistantMessage('ready-assistant', [{ type: 'text', text: content }]) }));
                emitCanonical(call, canonicalEvent({ type: 'turn_end', status: 'completed' }));
                emitCanonical(call, canonicalEvent({ type: 'agent_end', status: 'completed', metadata: { finalTurnId: 'turn_1' } }));
                call.resolve();
            } else {
                expect(call.signal?.aborted).toBe(true);
                expect(received.length).toBeGreaterThan(0);
                expect(received.length).toBeLessThan(4096);
                emitCanonical(call, canonicalEvent({ type: 'message_update', messageId: 'ready-assistant',
                    update: { kind: 'text_delta', text: 'LATE_AFTER_STOP' } }));
                call.reject(new DOMException('Aborted', 'AbortError'));
            }
            await waitForTurnCompletion(view);
            expect(view.chatHistory[1].content).toBe(content);
            const assistant = getElementByClass(containerEl, 'assistant');
            expect(allText(assistant)).toContain(content);
            getButtonByClass(assistant, 'copy-message-button').click();
            expect(navigator.clipboard.writeText).toHaveBeenCalledWith(content);
            expect(allText(containerEl)).not.toContain('LATE_AFTER_STOP');
            // One latest render per cooperative slice plus the first/final
            // render replaces thousands of whole-prefix Markdown parses. Count
            // actual slices: the time budget can yield before 64 ready chunks.
            expect(renderedMarkdown.length - 2).toBeLessThanOrEqual(sliceCount + 2);
            if (outcome === 'cancel') {
                expect(view.chatHistory[1].shareCardEligible).toBe(false);
                expect(allText(containerEl)).toContain('Generation cancelled');
            }
            await view.onClose();
        } finally {
            if (stopTimer !== undefined) clearTimeout(stopTimer);
        }
    });

    it('coalesces overlapping live markdown renders before the final markdown render', async () => {
        const { view, containerEl } = createView();
        const renderJobs: Array<{ markdown: string; el: MockElement; resolve: () => void }> = [];
        Object.defineProperty(globalThis, 'document', {
            configurable: true,
            value: withMockDomHelpers({
                createElement: (tagName: string) => new MockElement(tagName),
            }),
        });
        (MarkdownRenderer.render as unknown as jest.Mock<(app: unknown, markdown: string, el: MockElement) => void | Promise<void>>).mockImplementation((_app: unknown, markdown: string, el: MockElement) => {
            expect(el.parentElement).toBeNull();
            return new Promise<void>((resolve) => {
                renderJobs.push({
                    markdown,
                    el,
                    resolve: () => {
                        el.setText(markdown);
                        resolve();
                    },
                });
            });
        });
        await view.onOpen();

        getTextArea(containerEl).value = 'stream';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();

        streamCalls[0].onChunk('old chunk');
        streamCalls[0].onChunk('new chunk');
        expect(renderJobs.map((job) => job.markdown)).toEqual(['stream', 'old chunk']);
        expect(allText(containerEl)).not.toContain('old chunk');

        renderJobs[1].resolve();
        await flushPromises();
        await new Promise(resolve => setTimeout(resolve, 40));
        expect(allText(containerEl)).not.toContain('old chunk');
        expect(renderJobs.map((job) => job.markdown)).toEqual(['stream', 'old chunk', 'new chunk']);

        renderJobs[2].resolve();
        await flushPromises();
        expect(allText(containerEl)).toContain('new chunk');
        expect(allText(containerEl)).not.toContain('old chunk');
    });

    it('keeps the first text immediate and gives a costly scroll layout frame time before publishing more', async () => {
        const { view, containerEl } = createView();
        const renderedMarkdown: string[] = [];
        let nowMs = 0;
        const performanceNowSpy = jest.spyOn(globalThis.performance, 'now').mockImplementation(() => nowMs);
        try {
            (MarkdownRenderer.render as unknown as jest.Mock<(app: unknown, markdown: string, el: MockElement) => void | Promise<void>>).mockImplementation((_app: unknown, markdown: string, el: MockElement) => {
                renderedMarkdown.push(markdown);
                el.setText(markdown);
            });
            await view.onOpen();

            getTextArea(containerEl).value = 'frame prompt';
            void getButtonByText(containerEl, 'Ask').click();
            await flushPromises();

            streamCalls[0].onChunk('first text');
            await flushPromises();
            await flushPromises();
            expect(renderedMarkdown).toEqual(['frame prompt', 'first text']);
            expect(allText(containerEl)).toContain('first text');

            streamCalls[0].onChunk('second text');
            streamCalls[0].onChunk('latest text');
            await flushPromises();
            expect(renderedMarkdown).toEqual(['frame prompt', 'first text']);
            expect(allText(containerEl)).not.toContain('latest text');

            const responseDiv = getResponseDiv(view);
            jest.spyOn(responseDiv, 'scrollTo').mockImplementation(options => {
                // The existing layout/scroll operation costs more than the
                // publication interval; its end must leave time for interaction.
                nowMs = 100;
                responseDiv.scrollToCalls.push(options);
            });
            runAnimationFrames();
            await new Promise((resolve) => setTimeout(resolve, 40));
            await flushPromises();
            expect(renderedMarkdown).toEqual(['frame prompt', 'first text']);

            nowMs = 140;
            await new Promise((resolve) => setTimeout(resolve, 40));
            await flushPromises();
            await flushPromises();

            expect(renderedMarkdown).toEqual(['frame prompt', 'first text', 'latest text']);
            expect(renderedMarkdown).not.toContain('second text');
            expect(allText(containerEl)).toContain('latest text');
        } finally {
            performanceNowSpy.mockRestore();
        }
    });

    it.each([false, true])('persists a held terminal body before display and respects deletion %s', async deleted => {
        const manager = createWritableChatHistoryManager();
        const { view, containerEl } = createView({ chatHistoryManager: manager });
        await view.onOpen();
        getTextArea(containerEl).value = 'held prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await waitForStreamCallCount(streamCalls, 1);
        streamCalls[0].onChunk('old body');
        await flushPromises();
        const body = getElementsByClass(containerEl, 'message-content').at(-1)!;
        const bridges = (view as unknown as { markdownBridges: Set<NativeMarkdownBridge> }).markdownBridges;
        const bridge = [...bridges].at(-1)!;
        bridge.setHeld(true);
        streamCalls[0].onChunk('old body plus final body');
        streamCalls[0].resolve();
        await waitForTurnCompletion(view);
        expect(manager.recordTurn).toHaveBeenCalledWith(expect.objectContaining({
            entry: expect.objectContaining({ assistant: expect.objectContaining({ content: 'old body plus final body' }) }),
        }));
        expect(allText(body)).toBe('old body');
        expect(view.chatHistory.at(-1)?.content).toBe('old body plus final body');
        if (deleted) {
            await getButtonByClass(containerEl, 'delete-message-button').click();
            await flushPromises();
            bridge.showLatest();
            await flushPromises();
            expect(body.parentElement?.parentElement).toBeNull();
            expect(view.chatHistory).toEqual([]);
            expect(bridge.getState().disposed).toBe(true);
        } else {
            getButtonByClass(containerEl, 'pa-chat-markdown-update__show').click();
            await flushPromises();
            expect(allText(body)).toBe('old body plus final body');
            expect(bridge.getState().held).toBe(false);
        }
    });

    it('reuses the in-flight final live markdown render before committing a successful turn', async () => {
        const { view, containerEl } = createView();
        const renderJobs: Array<{ markdown: string; el: MockElement; resolve: () => void }> = [];
        Object.defineProperty(globalThis, 'document', {
            configurable: true,
            value: withMockDomHelpers({
                createElement: (tagName: string) => new MockElement(tagName),
            }),
        });
        (MarkdownRenderer.render as unknown as jest.Mock<(app: unknown, markdown: string, el: MockElement) => void | Promise<void>>).mockImplementation((_app: unknown, markdown: string, el: MockElement) => {
            return new Promise<void>((resolve) => {
                renderJobs.push({
                    markdown,
                    el,
                    resolve: () => {
                        el.setText(markdown);
                        resolve();
                    },
                });
            });
        });
        await view.onOpen();

        getTextArea(containerEl).value = 'async prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].onChunk('async answer');
        const assistantMessage = getElementByClass(containerEl, 'assistant');
        expect(renderJobs.map((job) => job.markdown)).toEqual(['async prompt', 'async answer']);

        streamCalls[0].resolve();
        await flushPromises();
        expect(renderJobs.map((job) => job.markdown)).toEqual(['async prompt', 'async answer']);
        expect(view.chatHistory).toEqual([]);
        expectHidden(getButtonByClass(containerEl, 'cancel-button'), 'cancel-button-visible', 'cancel-button-hidden');
        getButtonByClass(containerEl, 'cancel-button').click();
        expect(streamCalls[0].signal?.aborted).toBe(false);

        renderJobs[1].resolve();
        await flushPromises();
        await flushPromises();
        await flushPromises();

        expect(getElementByClass(containerEl, 'assistant')).toBe(assistantMessage);
        expect(view.chatHistory.map(({ hostProvenance: _provenance, runSourceSelection: _selection, inputLineage: _lineage, ...message }) => message)).toEqual([
            { role: 'user', content: 'async prompt' },
            { role: 'assistant', content: 'async answer' },
        ]);
        expect(allText(containerEl)).toContain('async answer');
    });

    it('restores cancel controls after clearing while final markdown rendering is in flight', async () => {
        const { view, containerEl } = createView();
        const renderJobs: Array<{ markdown: string; el: MockElement; resolve: () => void }> = [];
        (MarkdownRenderer.render as unknown as jest.Mock<(app: unknown, markdown: string, el: MockElement) => void | Promise<void>>).mockImplementation((_app: unknown, markdown: string, el: MockElement) => {
            return new Promise<void>((resolve) => {
                renderJobs.push({
                    markdown,
                    el,
                    resolve: () => {
                        el.setText(markdown);
                        resolve();
                    },
                });
            });
        });
        await view.onOpen();

        getTextArea(containerEl).value = 'first prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].onChunk('first answer');
        streamCalls[0].resolve();
        await flushPromises();
        expectHidden(getButtonByClass(containerEl, 'cancel-button'), 'cancel-button-visible', 'cancel-button-hidden');

        getButtonByText(containerEl, 'Clear Chat').click();
        await flushPromises();
        await flushPromises();
        expect(streamCalls[0].signal?.aborted).toBe(true);

        getTextArea(containerEl).value = 'second prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        expectVisible(getButtonByClass(containerEl, 'cancel-button'), 'cancel-button-visible', 'cancel-button-hidden');

        getButtonByClass(containerEl, 'cancel-button').click();
        expect(streamCalls[1].signal?.aborted).toBe(true);
        streamCalls[1].reject(new DOMException('Aborted', 'AbortError'));
        await flushPromises();

        renderJobs.find((job) => job.markdown === 'first answer')?.resolve();
        await flushPromises();
        expect(view.chatHistory).toEqual([]);
    });

    it('does not revive an in-flight assistant markdown render after cancellation', async () => {
        const { view, containerEl } = createView();
        const renderJobs: Array<{ markdown: string; el: MockElement; resolve: () => void }> = [];
        Object.defineProperty(globalThis, 'document', {
            configurable: true,
            value: withMockDomHelpers({
                createElement: (tagName: string) => new MockElement(tagName),
            }),
        });
        (MarkdownRenderer.render as unknown as jest.Mock<(app: unknown, markdown: string, el: MockElement) => void | Promise<void>>).mockImplementation((_app: unknown, markdown: string, el: MockElement) => {
            return new Promise<void>((resolve) => {
                renderJobs.push({
                    markdown,
                    el,
                    resolve: () => {
                        el.setText(markdown);
                        resolve();
                    },
                });
            });
        });
        await view.onOpen();

        getTextArea(containerEl).value = 'cancel prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        const call = streamCalls[0];
        call.onChunk('partial **answer**');
        await flushPromises();

        const pendingAnswer = renderJobs.find((job) => job.markdown === 'partial **answer**');
        expect(pendingAnswer).toBeDefined();
        getButtonByClass(containerEl, 'cancel-button').click();
        call.reject(new DOMException('Aborted', 'AbortError'));
        await flushPromises();
        await flushPromises();

        expect(allText(containerEl)).toContain('Generation cancelled');
        expect(allText(containerEl)).not.toContain('partial **answer**');
        expect(getButtonsByClass(containerEl, 'add-to-editor-message-button')).toHaveLength(0);

        pendingAnswer!.resolve();
        await flushPromises();
        await flushPromises();

        expect(view.chatHistory).toEqual([]);
        expect(allText(containerEl)).toContain('Generation cancelled');
        expect(allText(containerEl)).not.toContain('partial **answer**');
        expect(getButtonsByClass(containerEl, 'add-to-editor-message-button')).toHaveLength(0);
    });

    it('keeps the cancelled user prompt when markdown rendering resolves after cancel', async () => {
        const { view, containerEl } = createView();
        const renderJobs: Array<{ markdown: string; el: MockElement; resolve: () => void }> = [];
        Object.defineProperty(globalThis, 'document', {
            configurable: true,
            value: withMockDomHelpers({
                createElement: (tagName: string) => new MockElement(tagName),
            }),
        });
        (MarkdownRenderer.render as unknown as jest.Mock<(app: unknown, markdown: string, el: MockElement) => void | Promise<void>>).mockImplementation((_app: unknown, markdown: string, el: MockElement) => {
            return new Promise<void>((resolve) => {
                renderJobs.push({
                    markdown,
                    el,
                    resolve: () => {
                        el.setText(markdown);
                        resolve();
                    },
                });
            });
        });
        await view.onOpen();

        getTextArea(containerEl).value = 'late prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        const call = streamCalls[0];
        const pendingPrompt = renderJobs.find((job) => job.markdown === 'late prompt');
        expect(pendingPrompt).toBeDefined();
        getButtonByClass(containerEl, 'cancel-button').click();
        call.reject(new DOMException('Aborted', 'AbortError'));
        await flushPromises();
        await flushPromises();

        expect(allText(containerEl)).toContain('Generation cancelled');
        expect(allText(containerEl)).not.toContain('late prompt');
        pendingPrompt!.resolve();
        await flushPromises();

        expect(view.chatHistory).toEqual([]);
        expect(allText(containerEl)).toContain('late prompt');
        expect(allText(containerEl)).toContain('Generation cancelled');
    });

    it('keeps partial streamed content out of reusable editor actions after cancellation', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'partial prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        const call = streamCalls[0];
        call.onChunk('partial answer');
        expect(view.result).toBe('');
        expect(getButtonsByText(containerEl, 'Add to Editor')).toHaveLength(0);
        getButtonByClass(containerEl, 'cancel-button').click();
        call.reject(new DOMException('Aborted', 'AbortError'));
        await flushPromises();
        await flushPromises();

        expect(view.result).toBe('');
        expect(getButtonsByText(containerEl, 'Add to Editor')).toHaveLength(0);
    });

    it('keeps Ask disabled while empty and sends with Enter only when a draft exists', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        const textArea = getTextArea(containerEl);
        const askButton = getButtonByText(containerEl, 'Ask');
        expect(askButton.disabled).toBe(true);

        textArea.value = 'keyboard prompt';
        expect(askButton.disabled).toBe(false);
        textArea.dispatchEvent('keydown', {
            key: 'Enter',
            shiftKey: true,
            preventDefault: jest.fn(),
        });
        expect(streamCalls).toHaveLength(0);

        const preventDefault = jest.fn();
        textArea.dispatchEvent('keydown', {
            key: 'Enter',
            shiftKey: false,
            preventDefault,
        });
        await flushPromises();

        expect(preventDefault).toHaveBeenCalled();
        expect(streamCalls).toHaveLength(1);
        expect(streamCalls[0].prompt).toBe('keyboard prompt');
    });

    describe.each([
        { state: 'active composition', isComposing: true, keyCode: 13 },
        { state: 'IME commit after compositionend', isComposing: false, keyCode: 229 },
    ])('composer keys during $state', ({ isComposing, keyCode }) => {
        it('leaves Enter to the IME and sends the complete draft on the next ordinary Enter', async () => {
            const { view, containerEl } = createView();
            await view.onOpen();

            const textArea = getTextArea(containerEl);
            textArea.value = '请解释 ';
            const preventDefault = jest.fn();
            textArea.dispatchEvent('keydown', {
                key: 'Enter', shiftKey: false, isComposing, keyCode, preventDefault,
            });
            await flushPromises();

            expect(preventDefault).not.toHaveBeenCalled();
            expect(streamCalls).toHaveLength(0);
            expect(textArea.value).toBe('请解释 ');

            // The IME commits its pending English word after its confirmation key.
            textArea.value = '请解释 skill';
            textArea.dispatchEvent('keydown', {
                key: 'Enter', shiftKey: false, isComposing: false, keyCode: 13, preventDefault,
            });
            await flushPromises();

            expect(preventDefault).toHaveBeenCalledTimes(1);
            expect(streamCalls).toHaveLength(1);
            expect(streamCalls[0].prompt).toBe('请解释 skill');
        });

        it('does not interrupt IME confirmation with a generation wait hint', async () => {
            const { view, containerEl } = createView();
            await view.onOpen();

            const textArea = getTextArea(containerEl);
            textArea.value = 'first prompt';
            void getButtonByText(containerEl, 'Ask').click();
            await flushPromises();

            textArea.value = '下一条 ';
            const preventDefault = jest.fn();
            textArea.dispatchEvent('keydown', {
                key: 'Enter', shiftKey: false, isComposing, keyCode, preventDefault,
            });

            expect(preventDefault).not.toHaveBeenCalled();
            expect(streamCalls).toHaveLength(1);
            expect(textArea.value).toBe('下一条 ');
            expect(allText(containerEl)).not.toContain('Wait for this answer to finish or stop it first.');
        });

        it('leaves Escape to the IME before handling ordinary skill-menu dismissal', async () => {
            const { view, containerEl } = createView();
            await view.onOpen();
            await flushPromises();

            const textArea = getTextArea(containerEl);
            textArea.value = '#';
            const typeahead = getElementByClass(containerEl, 'pa-chat-skill-typeahead');
            expect(typeahead.hidden).toBe(false);

            const preventDefault = jest.fn();
            textArea.dispatchEvent('keydown', {
                key: 'Escape', isComposing, keyCode: isComposing ? 27 : keyCode, preventDefault,
            });

            expect(preventDefault).not.toHaveBeenCalled();
            expect(typeahead.hidden).toBe(false);
            textArea.dispatchEvent('keydown', {
                key: 'Escape', isComposing: false, keyCode: 27, preventDefault,
            });
            expect(preventDefault).toHaveBeenCalledTimes(1);
            expect(typeahead.hidden).toBe(true);
        });
    });

    it('keeps a draft next message during generation and shows the wait hint on Enter', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        const textArea = getTextArea(containerEl);
        textArea.value = 'first prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();

        textArea.value = 'next draft';
        textArea.dispatchEvent('keydown', {
            key: 'Enter',
            shiftKey: false,
            preventDefault: jest.fn(),
        });

        expect(streamCalls).toHaveLength(1);
        expect(textArea.value).toBe('next draft');
        expect(allText(containerEl)).toContain('Wait for this answer to finish or stop it first.');

        streamCalls[0].onChunk('first answer');
        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();

        expect(textArea.value).toBe('next draft');
        expect(getButtonByText(containerEl, 'Ask').disabled).toBe(false);
    });

    it('renders current-note empty state chips that fill the composer without sending', async () => {
        const { view, containerEl } = createView({ withMarkdownLeaf: true });
        await view.onOpen();

        expect(allText(containerEl)).toContain('Ask about your notes');
        getButtonByText(containerEl, 'Summarize current note').click();

        expect(getTextArea(containerEl).value).toBe('Summarize the current note.');
        expect(getButtonByText(containerEl, 'Ask').disabled).toBe(false);
        expect(streamCalls).toHaveLength(0);
    });

    it('localizes chat chrome from the Obsidian UI language hook', async () => {
        (globalThis.window as typeof globalThis.window & { i18next?: { language?: string } }).i18next = {
            language: 'zh-CN',
        };
        const { view, containerEl } = createView({ withMarkdownLeaf: true });
        await view.onOpen();
        await flushPromises();

        expect(getTextArea(containerEl).getAttribute('placeholder')).toBe('询问你的笔记...');
        expect(getButtonByText(containerEl, '提问').getAttribute('aria-label')).toBe('提问');
        expect(getButtonByText(containerEl, '总结当前笔记').disabled).toBe(false);
        expect(getElementByClass(containerEl, 'pa-chat-memory-chip').getAttribute('aria-label')).toBe('Memory 已就绪');

        getButtonByClass(containerEl, 'pa-chat-more-button').click();

        expect(getButtonByText(containerEl, '显示 Memory 状态')).toBeTruthy();
        expect(allText(containerEl)).toContain('询问你的笔记');
    });

    it('enables empty state chips when a markdown note becomes active', async () => {
        const { view, containerEl, app, markdownLeaf, markdownFile, emitWorkspaceEvent } = createView();
        await view.onOpen();

        expect(getButtonByText(containerEl, 'Summarize current note').disabled).toBe(true);
        expect(getButtonByText(containerEl, 'Find related notes').disabled).toBe(true);
        expect(getButtonByText(containerEl, 'Draft from current note').disabled).toBe(true);
        expect(allText(containerEl)).toContain('Open a note to use this.');
        app.workspace.getActiveFile.mockReturnValue(markdownFile);
        app.workspace.getActiveViewOfType.mockReturnValue(markdownLeaf.view);
        app.workspace.getMostRecentLeaf.mockReturnValue(markdownLeaf);
        app.workspace.getLeavesOfType.mockReturnValue([markdownLeaf]);

        emitWorkspaceEvent('active-leaf-change', markdownLeaf);

        expect(getButtonByText(containerEl, 'Summarize current note').disabled).toBe(false);
        expect(getButtonByText(containerEl, 'Find related notes').disabled).toBe(false);
        expect(getButtonByText(containerEl, 'Draft from current note').disabled).toBe(false);
        expect(allText(containerEl)).not.toContain('Open a note to use this.');

        getButtonByText(containerEl, 'Summarize current note').click();

        expect(getTextArea(containerEl).value).toBe('Summarize the current note.');
        expect(getButtonByText(containerEl, 'Ask').disabled).toBe(false);
    });

    it('refreshes the setup banner when Settings adds or removes the API token', async () => {
        const { view, containerEl, emitSettingsChanged, setAISetupIssue } = createView({
            withMarkdownLeaf: true,
            setupIssue: 'Add your API token in Settings first.',
        });
        await view.onOpen();

        expect(allText(containerEl)).toContain('Get Started');
        expect(allText(containerEl)).toContain('Add your API token in Settings first.');

        setAISetupIssue(null);
        await emitSettingsChanged();

        expect(allText(containerEl)).not.toContain('Get Started');
        expect(allText(containerEl)).not.toContain('Add your API token in Settings first.');
        expect(allText(containerEl)).toContain('Ask about your notes');
        expect(getButtonByText(containerEl, 'Summarize current note').disabled).toBe(false);

        setAISetupIssue('Add your API token in Settings first.');
        await emitSettingsChanged();

        expect(allText(containerEl)).toContain('Get Started');
        expect(allText(containerEl)).toContain('Add your API token in Settings first.');
    });

    it('checks an unknown saved token only after the user explicitly sends', async () => {
        const harness = createView({
            setupIssue: 'Your saved API token has not been checked yet.',
            inlineSetup: true,
            tokenState: 'unknown',
        });
        const { view, containerEl, plugin, setAISetupIssue, setTokenState } = harness;
        const refreshToken = plugin.refreshAPITokenPresence as jest.Mock;
        refreshToken.mockImplementation(() => {
            setTokenState('present');
            setAISetupIssue(null);
            return 'present';
        });
        await view.onOpen();

        expect(allText(containerEl)).not.toContain('Add your API token');
        expect(allText(containerEl)).not.toContain('Get Started');
        const textArea = getTextArea(containerEl);
        textArea.value = 'Hello';
        expect(refreshToken).not.toHaveBeenCalled();

        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();

        expect(refreshToken).toHaveBeenCalledTimes(1);
        expect(streamCalls).toHaveLength(1);
        streamCalls[0].resolve();
        await flushPromises();
    });

    it('keeps an unknown token neutral when an explicit check is unavailable', async () => {
        const { view, containerEl, plugin } = createView({
            setupIssue: 'Your saved API token has not been checked yet.',
            inlineSetup: true,
            tokenState: 'unknown',
        });
        await view.onOpen();
        getTextArea(containerEl).value = 'Hello';

        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();

        expect(plugin.refreshAPITokenPresence).toHaveBeenCalledTimes(1);
        expect(streamCalls).toHaveLength(0);
        expect(allText(containerEl)).toContain('has not been checked yet');
        expect(allText(containerEl)).not.toContain('Add your API token');
    });

    it('reuses an existing token when a provider preset completes partial setup', async () => {
        const { view, containerEl, plugin } = createView({
            setupIssue: 'Complete the AI provider URL and model in Settings first.',
            inlineSetup: true,
            tokenState: 'present',
        });
        await view.onOpen();

        const providerGroup = getElementByClass(containerEl, 'pa-chat-setup-providers');
        expect(providerGroup.getAttribute('role')).toBe('group');
        expect(providerGroup.getAttribute('aria-labelledby')).toBeTruthy();
        getButtonByText(containerEl, 'OpenAI').click();
        const tokenRow = getElementByClass(containerEl, 'pa-chat-setup-token-row');
        const start = getButtonByText(containerEl, 'Start');
        expect(tokenRow.classList.contains('pa-hidden')).toBe(true);
        expect(start.disabled).toBe(false);
        const completeAISetup = plugin.completeAISetup as jest.Mock;

        await start.click();

        expect(completeAISetup).toHaveBeenCalledWith({ presetKey: 'openai' });
    });

    it('keeps inline setup retryable with visible live feedback after a save failure', async () => {
        const { view, containerEl } = createView({
            setupIssue: 'Add your API token in Settings first.',
            inlineSetup: true,
            tokenState: 'missing',
            setupResult: { ok: false, code: 'settings_save_failed' },
        });
        await view.onOpen();

        const tokenInput = getElementByClass(containerEl, 'pa-chat-setup-token-input');
        const start = getButtonByText(containerEl, 'Start');
        const form = getElementByClass(containerEl, 'pa-chat-setup-form');
        expect(start.disabled).toBe(true);
        tokenInput.value = 'sk-test';
        expect(start.disabled).toBe(false);

        const pending = start.click() as Promise<void>;
        expect(form.getAttribute('aria-busy')).toBe('true');
        await pending;

        const status = getElementByClass(containerEl, 'pa-chat-setup-status');
        expect(status.getAttribute('role')).toBe('status');
        expect(status.getAttribute('aria-live')).toBe('polite');
        expect(status.classList.contains('is-error')).toBe(true);
        expect(allText(status)).toContain('Could not save this AI setup');
        expect(form.getAttribute('aria-busy')).toBeNull();
        expect(start.disabled).toBe(false);
    });

    it('submits valid token-only setup with Enter and restores composer focus', async () => {
        const documentWithFocus = { activeElement: null as MockElement | null };
        Object.defineProperty(globalThis, 'document', {
            configurable: true,
            value: withMockDomHelpers(documentWithFocus),
        });
        const { view, containerEl, plugin } = createView({
            setupIssue: 'Add your API token in Settings first.',
            inlineSetup: true,
            tokenState: 'missing',
        });
        await view.onOpen();
        const tokenInput = getElementByClass(containerEl, 'pa-chat-setup-token-input');
        tokenInput.value = 'sk-test';
        tokenInput.focus();
        const preventDefault = jest.fn();

        tokenInput.dispatchEvent('keydown', { key: 'Enter', preventDefault });
        await flushPromises();

        expect(preventDefault).toHaveBeenCalledTimes(1);
        expect(plugin.completeAISetup).toHaveBeenCalledWith({ token: 'sk-test' });
        expect(documentWithFocus.activeElement).toBe(getTextArea(containerEl));
    });

    it('does not focus the composer after pointer setup submission', async () => {
        const documentWithFocus = { activeElement: null as MockElement | null };
        Object.defineProperty(globalThis, 'document', {
            configurable: true,
            value: withMockDomHelpers(documentWithFocus),
        });
        const { view, containerEl } = createView({
            setupIssue: 'Add your API token in Settings first.',
            inlineSetup: true,
            tokenState: 'missing',
        });
        await view.onOpen();
        const tokenInput = getElementByClass(containerEl, 'pa-chat-setup-token-input');
        tokenInput.value = 'sk-test';
        const start = getButtonByText(containerEl, 'Start');
        start.focus();

        await start.click(1);

        expect(documentWithFocus.activeElement).toBe(start);
        expect(documentWithFocus.activeElement).not.toBe(getTextArea(containerEl));
    });

    it('does not restore composer focus when keyboard setup finishes after the session closes', async () => {
        let resolveSetup: ((result: { ok: true }) => void) | undefined;
        const documentWithFocus = { activeElement: null as MockElement | null };
        Object.defineProperty(globalThis, 'document', {
            configurable: true,
            value: withMockDomHelpers(documentWithFocus),
        });
        const { view, containerEl, plugin } = createView({
            setupIssue: 'Add your API token in Settings first.',
            inlineSetup: true,
            tokenState: 'missing',
        });
        (plugin.completeAISetup as jest.Mock).mockImplementationOnce(() => new Promise<{ ok: true }>((resolve) => {
            resolveSetup = resolve;
        }));
        await view.onOpen();
        const tokenInput = getElementByClass(containerEl, 'pa-chat-setup-token-input');
        tokenInput.value = 'sk-test';
        tokenInput.focus();

        tokenInput.dispatchEvent('keydown', { key: 'Enter', preventDefault: jest.fn() });
        await flushPromises();
        await view.onClose();
        documentWithFocus.activeElement = null;
        resolveSetup!({ ok: true });
        await flushPromises();

        expect(documentWithFocus.activeElement).toBeNull();
    });


    it('opens Context usage only on activation and respects IME Escape and popup focus', async () => {
        type MenuEvent = { key?: string; target?: MockElement; preventDefault: () => void };
        type MenuListener = (event: MenuEvent) => void;
        const documentListeners = new Map<string, MenuListener[]>();
        const documentLike = {
            activeElement: null as MockElement | null,
            addEventListener: jest.fn((event: string, listener: MenuListener) => {
                const listeners = documentListeners.get(event) ?? [];
                listeners.push(listener);
                documentListeners.set(event, listeners);
            }),
            removeEventListener: jest.fn((event: string, listener: MenuListener) => {
                const listeners = documentListeners.get(event) ?? [];
                const index = listeners.indexOf(listener);
                if (index !== -1) listeners.splice(index, 1);
            }),
        };
        Object.defineProperty(globalThis, 'document', {
            configurable: true,
            value: withMockDomHelpers(documentLike),
        });
        const { view, containerEl } = createView();
        await view.onOpen();
        const textArea = getTextArea(containerEl);
        const ring = getButtonByClass(containerEl, 'pa-chat-context-usage-ring');
        const ringSvg = getElementByClass(ring, 'pa-chat-context-usage-ring-svg');
        expect(ringSvg.tagName).toBe('svg');
        expect(ringSvg.namespaceURI).toBe('http://www.w3.org/2000/svg');
        expect(getElementByClass(ringSvg, 'pa-chat-context-usage-ring-progress').tagName).toBe('circle');
        const moreButton = getButtonByClass(containerEl, 'pa-chat-more-button');
        const composerMenu = getElementByClass(containerEl, 'pa-chat-composer-menu');
        const contextMenu = getElementByClass(containerEl, 'pa-chat-context-usage-menu');
        const pressEscape = (target: MockElement) => {
            const event = { key: 'Escape', target, preventDefault: jest.fn() };
            for (const listener of documentListeners.get('keydown') ?? []) listener(event);
            return event.preventDefault;
        };

        expect(ring.hidden).toBe(false);
        expect(ring.getAttribute('title')).toBeNull();
        expect(ring.getAttribute('aria-controls')).toBe(contextMenu.id);
        ring.dispatchEvent('pointerenter', {});
        ring.focus();
        ring.dispatchEvent('focus', {});
        expect(contextMenu.hidden).toBe(true);

        moreButton.click();
        expect(composerMenu.hidden).toBe(false);
        expect(getButtonsByText(composerMenu, 'Context usage')).toHaveLength(0);
        ring.click(); // The browser also delivers a click for native button keyboard activation.
        expect(composerMenu.hidden).toBe(true);
        expect(contextMenu.hidden).toBe(false);
        expect(ring.getAttribute('aria-expanded')).toBe('true');

        textArea.focus();
        textArea.dispatchEvent('compositionstart');
        expect(pressEscape(textArea)).not.toHaveBeenCalled();
        expect(contextMenu.hidden).toBe(false);
        expect(documentLike.activeElement).toBe(textArea);
        textArea.dispatchEvent('compositionend');
        expect(pressEscape(textArea)).toHaveBeenCalledTimes(1);
        expect(contextMenu.hidden).toBe(true);
        expect(ring.getAttribute('aria-expanded')).toBe('false');
        expect(documentLike.activeElement).toBe(ring);

        ring.click();
        moreButton.click();
        expect(contextMenu.hidden).toBe(true);
        expect(composerMenu.hidden).toBe(false);
        expect(pressEscape(moreButton)).toHaveBeenCalledTimes(1);
        expect(composerMenu.hidden).toBe(true);
        expect(documentLike.activeElement).toBe(moreButton);

        ring.click();
        textArea.focus();
        for (const listener of documentListeners.get('pointerdown') ?? []) {
            listener({ target: textArea, preventDefault: jest.fn() });
        }
        expect(contextMenu.hidden).toBe(true);
        expect(documentLike.activeElement).toBe(textArea);
        ring.click();
        ring.click();
        expect(contextMenu.hidden).toBe(true);
        expect(documentLike.activeElement).toBe(ring);

        const externalEscapeTarget = getButtonByClass(containerEl, 'pa-chat-add-images');
        ring.click();
        expect(contextMenu.hidden).toBe(false);
        externalEscapeTarget.focus();
        expect(pressEscape(externalEscapeTarget)).not.toHaveBeenCalled();
        expect(contextMenu.hidden).toBe(false);
        expect(documentLike.activeElement).toBe(externalEscapeTarget);
        pressEscape(ring);
        expect(contextMenu.hidden).toBe(true);
        expect(documentLike.activeElement).toBe(ring);

        moreButton.click();
        expect(composerMenu.hidden).toBe(false);
        externalEscapeTarget.focus();
        expect(pressEscape(externalEscapeTarget)).not.toHaveBeenCalled();
        expect(composerMenu.hidden).toBe(false);
        expect(documentLike.activeElement).toBe(externalEscapeTarget);
        pressEscape(moreButton);
        expect(composerMenu.hidden).toBe(true);
        expect(documentLike.activeElement).toBe(moreButton);
    });

    it('keeps the default 200k window in the menu without a fake percentage ring', async () => {
        const { view, containerEl, emitChatContextWindowChanged } = createView();
        await view.onOpen();
        const ring = getButtonByClass(containerEl, 'pa-chat-context-usage-ring');
        const contextMenu = getElementByClass(containerEl, 'pa-chat-context-usage-menu');
        const progress = getElementByClass(ring, 'pa-chat-context-usage-ring-progress');
        const emptyOffset = progress.getAttribute('stroke-dashoffset');
        ring.click();
        expect(allText(contextMenu)).toContain('0 / 200K tokens (default window)');
        const textArea = getTextArea(containerEl);
        textArea.value = 'Answer without a trusted denominator.';
        getElementByClass(containerEl, 'send-button-visible').click();
        await waitForStreamCallCount(streamCalls, 1);
        // The live lookup can finish while asynchronous preparation is still
        // running. The start event must keep the request's older snapshot.
        mockGetChatContextWindow.mockReturnValue({
            routeKey: 'openai:gpt-test',
            contextWindowTokens: 1_000_000,
            windowSource: 'verified',
        });
        streamCalls[0].options.onContextUsage!({
            type: 'request_start',
            conversationId: 'context-usage-conversation',
            runId: 'context-usage-run',
            turnId: 'turn-1',
            messageId: 'message-1',
            attemptId: 'attempt-1',
            routeKey: 'openai:gpt-test',
            route: { provider: 'openai', model: 'gpt-test', baseURL: 'https://api.openai.com/v1' },
            contextWindow: { contextWindowTokens: 200_000, windowSource: 'default' },
            estimatedPromptTokens: 160_000,
            estimateMethod: 'cjk_text_and_serialized_schema',
        });
        expect(ring.hidden).toBe(false);
        expect(progress.getAttribute('stroke-dashoffset')).toBe(emptyOffset);
        expect(contextMenu.hidden).toBe(false);
        expect(allText(contextMenu)).toContain('This input is about 160K tokens');
        expect(allText(contextMenu)).toContain('Default window 200K tokens');
        expect(allText(contextMenu)).not.toContain('%');

        await emitChatContextWindowChanged({ routeKey: 'openai:gpt-test' });
        expect(ring.hidden).toBe(false);
        expect(progress.getAttribute('stroke-dashoffset')).not.toBe(emptyOffset);
        expect(ring.getAttribute('aria-label')).toContain('This input is about 16% of the window');
        expect(allText(contextMenu)).toContain('About 160K / 1M tokens');

        await emitChatContextWindowChanged({ routeKey: 'another-route' });
        expect(ring.hidden).toBe(false);
        expect(allText(contextMenu)).toContain('About 160K / 1M tokens');

        await getButtonByText(containerEl, 'Clear Chat').click();
        await flushPromises();
        expect(progress.getAttribute('stroke-dashoffset')).toBe(emptyOffset);
        expect(allText(contextMenu)).toContain('0 / 1M tokens');
    });

    it('shows a manual 200k denominator as an 80% ring', async () => {
        mockGetChatContextWindow.mockReturnValue({
            routeKey: 'dashscope:manual-200k',
            contextWindowTokens: 200_000,
            windowSource: 'manual',
        });
        const { view, containerEl, emitSettingsChanged } = createView();
        await view.onOpen();
        const ring = getButtonByClass(containerEl, 'pa-chat-context-usage-ring');
        const contextMenu = getElementByClass(containerEl, 'pa-chat-context-usage-menu');
        const progress = getElementByClass(ring, 'pa-chat-context-usage-ring-progress');
        const emptyOffset = progress.getAttribute('stroke-dashoffset');
        ring.click();
        expect(allText(contextMenu)).toContain('0 / 200K tokens');
        expect(allText(contextMenu)).not.toContain('default window');
        const textArea = getTextArea(containerEl);
        textArea.value = 'Use the selected evidence.';
        getElementByClass(containerEl, 'send-button-visible').click();
        await waitForStreamCallCount(streamCalls, 1);
        streamCalls[0].options.onContextUsage!({
            type: 'request_start',
            conversationId: 'context-usage-conversation',
            runId: 'context-usage-run',
            turnId: 'turn-1',
            messageId: 'message-1',
            attemptId: 'attempt-1',
            routeKey: 'dashscope:manual-200k',
            route: { provider: 'qwen', model: 'test-model', baseURL: 'https://example.test/v1' },
            contextWindow: { contextWindowTokens: 200_000, windowSource: 'manual' },
            estimatedPromptTokens: 160_000,
            estimateMethod: 'cjk_text_and_serialized_schema',
        });
        const usage = streamCalls[0].options.onContextUsage!;
        expect(ring.hidden).toBe(false);
        expect(progress.getAttribute('stroke-dashoffset')).not.toBe(emptyOffset);
        expect(ring.getAttribute('aria-label')).toContain('This input is about 80% of the window');
        expect(allText(contextMenu)).toContain('This input is about 80% of the window');
        expect(allText(contextMenu)).toContain('About 160K / 200K tokens');

        usage({
            type: 'request_success',
            conversationId: 'context-usage-conversation',
            runId: 'context-usage-run',
            turnId: 'turn-1',
            messageId: 'message-1',
            attemptId: 'attempt-1',
            routeKey: 'dashscope:manual-200k',
            route: { provider: 'qwen', model: 'test-model', baseURL: 'https://example.test/v1' },
            contextWindow: { contextWindowTokens: 200_000, windowSource: 'manual' },
            inputTokens: 250_000,
            measured: true,
        });
        expect(ring.hidden).toBe(false);
        expect(progress.getAttribute('stroke-dashoffset')).toBe(emptyOffset);
        expect(allText(contextMenu)).toContain('Last input about 250K tokens');
        expect(allText(contextMenu)).not.toContain('%');
        expect(allText(contextMenu)).not.toContain(' / ');

        mockGetChatContextWindow.mockReturnValue({
            routeKey: 'dashscope:manual-200k',
            contextWindowTokens: 400_000,
            windowSource: 'manual',
        });
        await emitSettingsChanged();
        expect(ring.hidden).toBe(false);
        expect(ring.getAttribute('aria-label')).toContain('Last input about 63% of the window');
        expect(allText(contextMenu)).toContain('About 250K / 400K tokens');
        await emitSettingsChanged();
        expect(ring.hidden).toBe(false);

        mockGetChatContextWindow.mockReturnValue({
            routeKey: 'dashscope:manual-200k',
            contextWindowTokens: 200_000,
            windowSource: 'manual',
        });
        await emitSettingsChanged();
        expect(ring.hidden).toBe(false);
        expect(progress.getAttribute('stroke-dashoffset')).toBe(emptyOffset);
        expect(allText(contextMenu)).toContain('No usage record yet.');
    });

    it('keeps the initial Context usage ring directly available at the 360px compact boundary', async () => {
        const { view, containerEl } = createView({ panelWidth: 360 });
        await view.onOpen();
        const ring = getButtonByClass(containerEl, 'pa-chat-context-usage-ring');
        const contextMenu = getElementByClass(containerEl, 'pa-chat-context-usage-menu');
        expect(containerEl.classList.contains('is-compact')).toBe(true);
        expect(ring.hidden).toBe(false);
        ring.click();
        expect(contextMenu.hidden).toBe(false);
        expect(allText(contextMenu)).toContain('0 / 200K tokens (default window)');
    });

    it('tracks two suspended main requests and restores the prior successful reading', async () => {
        mockGetChatContextWindow.mockReturnValue({
            routeKey: 'dashscope:verified-window',
            contextWindowTokens: 1_000_000,
            windowSource: 'verified',
        });
        const { view, containerEl, emitSettingsChanged } = createView();
        await view.onOpen();
        const textArea = getTextArea(containerEl);
        textArea.value = 'Use the available evidence.';
        getElementByClass(containerEl, 'send-button-visible').click();
        await waitForStreamCallCount(streamCalls, 1);
        const usage = streamCalls[0].options.onContextUsage!;
        const route = { provider: 'qwen', model: 'test-model', baseURL: 'https://example.test/v1' };
        const contextWindow = { contextWindowTokens: 1_000_000, windowSource: 'verified' as const };
        const identity = {
            conversationId: 'context-usage-conversation',
            runId: 'context-usage-run',
            routeKey: 'dashscope:verified-window',
            route,
            contextWindow,
        };
        const ring = getButtonByClass(containerEl, 'pa-chat-context-usage-ring');
        const contextMenu = getElementByClass(containerEl, 'pa-chat-context-usage-menu');

        usage({
            type: 'request_start',
            ...identity,
            turnId: 'turn-1',
            messageId: 'message-1',
            attemptId: 'attempt-1',
            estimatedPromptTokens: 99,
            estimateMethod: 'cjk_text_and_serialized_schema',
        });
        expect(ring.hidden).toBe(false);
        expect(ring.getAttribute('aria-label')).toContain('This input is about 99 tokens');
        ring.click();
        expect(contextMenu.hidden).toBe(false);
        expect(allText(contextMenu)).toContain('This input is about 99 tokens');
        expect(allText(contextMenu)).toContain('About 99 / 1M tokens');

        usage({
            type: 'request_success',
            ...identity,
            turnId: 'turn-1',
            messageId: 'message-1',
            attemptId: 'attempt-1',
            inputTokens: 12,
            measured: true,
        });
        expect(ring.hidden).toBe(false);
        expect(allText(contextMenu)).toContain('Last input 12 tokens');
        usage({
            type: 'request_success',
            ...identity,
            turnId: 'turn-1',
            messageId: 'message-1',
            attemptId: 'attempt-1',
            inputTokens: 13,
            measured: true,
        });
        expect(allText(contextMenu)).toContain('Last input 13 tokens');

        usage({
            type: 'request_start',
            ...identity,
            turnId: 'turn-2',
            messageId: 'message-2',
            attemptId: 'attempt-2',
            estimatedPromptTokens: 150,
            estimateMethod: 'cjk_text_and_serialized_schema',
        });
        expect(ring.getAttribute('aria-label')).toContain('This input is about 150 tokens');

        usage({
            type: 'request_end',
            ...identity,
            turnId: 'turn-1',
            messageId: 'message-1',
            attemptId: 'attempt-1',
            status: 'cancelled',
        });
        expect(ring.getAttribute('aria-label')).toContain('This input is about 150 tokens');

        usage({
            type: 'request_end',
            ...identity,
            turnId: 'turn-2',
            messageId: 'message-2',
            attemptId: 'attempt-2',
            status: 'cancelled',
        });
        expect(ring.hidden).toBe(false);
        expect(allText(contextMenu)).toContain('Last input 13 tokens');

        mockGetChatContextWindow.mockReturnValue({
            routeKey: 'dashscope:changed-model',
            contextWindowTokens: 1_000_000,
            windowSource: 'verified',
        });
        await emitSettingsChanged();
        expect(ring.hidden).toBe(false);
        expect(allText(contextMenu)).toContain('No usage record yet.');
        usage({
            type: 'request_success',
            ...identity,
            turnId: 'turn-2',
            messageId: 'message-2',
            attemptId: 'attempt-2',
            inputTokens: 150,
            measured: true,
        });
        expect(allText(contextMenu)).toContain('No usage record yet.');
    });

    it('uses panel-width density classes instead of viewport media queries', async () => {
        const { view, containerEl } = createView({ panelWidth: 340 });
        await view.onOpen();

        expect(containerEl.classList.contains('is-narrow')).toBe(true);
        expect(containerEl.classList.contains('is-compact')).toBe(true);
    });








    it('keeps role identicon colors stable while varying shapes by session seed', () => {
        const firstAssistantModel = getChatRoleIdenticonModel('assistant', 'session-alpha');
        const secondAssistantModel = getChatRoleIdenticonModel('assistant', 'session-alpha');
        const nextAssistantModel = getChatRoleIdenticonModel('assistant', 'session-bravo');
        const userModel = getChatRoleIdenticonModel('user', 'session-alpha');

        expect(firstAssistantModel.cells).toEqual(secondAssistantModel.cells);
        expect(firstAssistantModel.emptyCells).toEqual(secondAssistantModel.emptyCells);
        expect(firstAssistantModel.cells).not.toEqual(nextAssistantModel.cells);
        expect(firstAssistantModel.emptyCells).not.toEqual(nextAssistantModel.emptyCells);
        expect(userModel.cells).not.toEqual(firstAssistantModel.cells);
        expect(firstAssistantModel.fill).toBe('var(--pa-chat-role-identicon-purple)');
        expect(nextAssistantModel.fill).toBe(firstAssistantModel.fill);
        expect(userModel.fill).toBe('var(--pa-chat-role-identicon-blue)');
        expect(firstAssistantModel.cells.length).toBeGreaterThan(0);
        expect(firstAssistantModel.cells.length + firstAssistantModel.emptyCells.length).toBe(25);
        for (const cell of firstAssistantModel.cells) {
            expect(cell.col).toBeGreaterThanOrEqual(0);
            expect(cell.col).toBeLessThan(5);
            expect(cell.row).toBeGreaterThanOrEqual(0);
            expect(cell.row).toBeLessThan(5);
            expect(cell.delayMs).toBe(cell.row * 280);
        }
    });








    it('hides chat history previews that duplicate the title', () => {
        expect(getDistinctChatHistoryPreview(
            '移动端 smoke： 请用一句话说明当前笔记标题，并提到 pa-p…',
            '移动端 smoke： 请用一句话说明当前笔记标题，并提到 pa-positive-snippet-token-1701。',
        )).toBe('');
        expect(getDistinctChatHistoryPreview(
            'Smoke test only. Reply exactly: PA_SMOKE_OK',
            'Smoke test only. Reply exactly: PA_SMOKE_OK',
        )).toBe('');
        expect(getDistinctChatHistoryPreview(
            'Memory setup',
            'Different note context was used.',
        )).toBe('Different note context was used.');
    });


    it('anchors Memory and More menus inside their composer action controls', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();
        await flushPromises();

        const actions = getElementByClass(containerEl, 'pa-chat-composer-actions');
        const composerRow = getElementByClass(containerEl, 'pa-chat-composer-row');
        const askButton = getButtonByText(containerEl, 'Ask');
        const memoryControl = getElementByClass(containerEl, 'pa-chat-memory-control');
        const sourceScopeControl = getElementByClass(containerEl, 'pa-chat-source-scope-control');
        const ringControl = getElementByClass(containerEl, 'pa-chat-context-usage-ring-control');
        const memoryChip = getButtonByClass(containerEl, 'pa-chat-memory-chip');
        const memoryMenu = getElementByClass(containerEl, 'pa-chat-memory-menu');
        const cancelButton = getButtonByClass(containerEl, 'cancel-button');
        const moreControl = getElementByClass(containerEl, 'pa-chat-more-control');
        const moreButton = getButtonByClass(containerEl, 'pa-chat-more-button');
        const composerMenu = getElementByClass(containerEl, 'pa-chat-composer-menu');

        expect(composerRow.children).toEqual([
            getElementByClass(containerEl, 'pa-chat-image-draft'),
            getElementByClass(containerEl, 'pa-chat-create-image-intent'),
            getElementByClass(containerEl, 'pa-chat-writing-intent'),
            getElementByClass(containerEl, 'pa-chat-ghost-intent'),
            getTextArea(containerEl), actions,
        ]);
        expect(actions.parentElement).toBe(composerRow);
        const leftActions = getElementByClass(containerEl, 'pa-chat-composer-left-actions');
        const rightActions = getElementByClass(containerEl, 'pa-chat-composer-right-actions');
        const imageActions = getElementByClass(containerEl, 'pa-chat-image-actions');
        const transportActions = getElementByClass(containerEl, 'pa-chat-transport-actions');
        expect(actions.children.filter((child) => child.tagName !== 'input')).toEqual([
            leftActions, rightActions,
        ]);
        expect(imageActions.children).toEqual([getButtonByClass(containerEl, 'pa-chat-add-images')]);
        expect(leftActions.children).toEqual([
            imageActions, moreControl, getElementByClass(leftActions, 'pa-chat-popover-control'),
        ]);
        expect(rightActions.children).toEqual([
            ringControl, memoryControl, sourceScopeControl,
            getButtonByClass(containerEl, 'pa-chat-debug-button'), transportActions,
        ]);
        expect(transportActions.children).toEqual([askButton, cancelButton]);
        expect(transportActions.hidden).toBe(true);
        getTextArea(containerEl).value = '   ';
        expect(transportActions.hidden).toBe(true);
        expect(askButton.hidden).toBe(true);
        expect(cancelButton.hidden).toBe(true);
        expect(ringControl.children).toContain(getElementByClass(containerEl, 'pa-chat-context-usage-menu'));
        expect(getButtonsByText(actions, 'Add to Editor')).toHaveLength(0);
        expect(memoryControl.children).toContain(memoryChip);
        expect(memoryControl.children).toContain(memoryMenu);
        expect(sourceScopeControl.children).toContain(getButtonByClass(containerEl, 'pa-chat-source-scope-button'));
        expect(sourceScopeControl.children).toContain(getElementByClass(containerEl, 'pa-chat-source-scope-menu'));
        expect(moreControl.children).toContain(moreButton);
        expect(moreControl.children).toContain(composerMenu);
        expect(memoryChip.classList.contains('pa-chat-icon-button')).toBe(true);
        expect(memoryChip.classList.contains('personal-assistant-ai-statusbar')).toBe(true);
        expect(memoryChip.classList.contains('personal-assistant-ai-statusbar-ready')).toBe(true);
        expect(memoryChip.getAttribute('aria-label')).toBe('Memory ready');
    });


    it('shows bundled guide candidates from the composer trigger even with retired settings disabled', async () => {
        const { view, containerEl, plugin } = createView();
        Object.assign(plugin.settings, { skillContextEnabled: false, enabledSkillIds: [] });
        await view.onOpen();
        await flushPromises();

        getTextArea(containerEl).value = '#';

        const typeahead = getElementByClass(containerEl, 'pa-chat-skill-typeahead');
        expect(typeahead.hidden).toBe(false);
        expect(getElementsByClass(typeahead, 'pa-chat-skill-typeahead-item')).toHaveLength(7);
        expect(allText(typeahead)).toContain('Vault Link Health');
        expect(allText(typeahead)).toContain('#pa-vault-link-health');
        getTextArea(containerEl).value = '#obsidian-templater';
        expect(allText(typeahead)).toContain('#obsidian-templater');
    });

    it('filters bundled guide candidates by the typed query and inserts the selected skill token', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();
        await flushPromises();

        const textArea = getTextArea(containerEl);
        textArea.value = 'Use #pa-vault-';
        const typeahead = getElementByClass(containerEl, 'pa-chat-skill-typeahead');

        expect(getElementsByClass(typeahead, 'pa-chat-skill-typeahead-item')).toHaveLength(1);
        getElementsByClass(typeahead, 'pa-chat-skill-typeahead-item')[0].click();

        expect(textArea.value).toBe('Use #pa-vault-link-health ');
        expect(typeahead.hidden).toBe(true);
    });

    it('reserves bottom clearance when the Obsidian status bar overlaps the chat view', async () => {
        const { view, containerEl } = createView({ panelWidth: 900 });
        const statusBar = new MockElement('div');
        containerEl.boundingRect = { left: 0, top: 0, right: 900, bottom: 700, width: 900, height: 700 };
        statusBar.boundingRect = { left: 600, top: 672, right: 900, bottom: 700, width: 300, height: 28 };
        Object.defineProperty(globalThis, 'document', {
            configurable: true,
            value: withMockDomHelpers({
                body: {
                    querySelector: jest.fn((selector: string) => selector === '.status-bar' ? statusBar : null),
                },
            }),
        });

        await view.onOpen();

        expect(containerEl.style.getPropertyValue('--pa-chat-status-bar-clearance')).toBe('28px');
    });

    it('rechecks status bar clearance after the first chat layout frame settles', async () => {
        const { view, containerEl } = createView({ panelWidth: 900 });
        const statusBar = new MockElement('div');
        containerEl.boundingRect = { left: 0, top: 0, right: 900, bottom: 0, width: 900, height: 0 };
        statusBar.boundingRect = { left: 600, top: 672, right: 900, bottom: 700, width: 300, height: 28 };
        Object.defineProperty(globalThis, 'document', {
            configurable: true,
            value: withMockDomHelpers({
                body: {
                    querySelector: jest.fn((selector: string) => selector === '.status-bar' ? statusBar : null),
                },
            }),
        });

        await view.onOpen();

        expect(containerEl.style.getPropertyValue('--pa-chat-status-bar-clearance')).toBe('0px');
        expect(animationFrames).toHaveLength(1);

        containerEl.boundingRect = { left: 0, top: 0, right: 900, bottom: 700, width: 900, height: 700 };
        runAnimationFrames();

        expect(containerEl.style.getPropertyValue('--pa-chat-status-bar-clearance')).toBe('28px');
    });

    it('updates bottom clearance when the Obsidian status bar appears after chat opens', async () => {
        const { view, containerEl } = createView({ panelWidth: 900 });
        const body = new MockElement('body');
        type MockMutationObserverInstance = {
            callback: MutationCallback;
            observe: jest.Mock;
            disconnect: jest.Mock;
        };
        const mutationObservers: MockMutationObserverInstance[] = [];
        class MockMutationObserver {
            readonly observe = jest.fn();
            readonly disconnect = jest.fn();

            constructor(readonly callback: MutationCallback) {
                mutationObservers.push(this);
            }
        }
        containerEl.boundingRect = { left: 0, top: 0, right: 900, bottom: 700, width: 900, height: 700 };
        Object.defineProperty(globalThis, 'document', {
            configurable: true,
            value: withMockDomHelpers({ body }),
        });
        Object.defineProperty(globalThis, 'MutationObserver', {
            configurable: true,
            value: MockMutationObserver,
        });

        await view.onOpen();
        expect(containerEl.style.getPropertyValue('--pa-chat-status-bar-clearance')).toBe('0px');
        expect(mutationObservers).toHaveLength(1);
        expect(mutationObservers[0].observe).toHaveBeenCalledWith(body, {
            attributes: true,
            attributeFilter: ['class', 'style'],
            childList: true,
            subtree: true,
        });

        const unrelated = body.createDiv({ cls: 'not-status-bar' });
        mutationObservers[0].callback([
            {
                type: 'childList',
                target: body,
                addedNodes: [unrelated],
            } as unknown as MutationRecord,
        ], {} as MutationObserver);
        expect(animationFrames).toHaveLength(0);

        const statusBar = body.createDiv({ cls: 'status-bar' });
        statusBar.boundingRect = { left: 600, top: 672, right: 900, bottom: 700, width: 300, height: 28 };
        mutationObservers[0].callback([
            {
                type: 'childList',
                target: body,
                addedNodes: [statusBar],
            } as unknown as MutationRecord,
        ], {} as MutationObserver);
        mutationObservers[0].callback([
            {
                type: 'attributes',
                target: statusBar,
                addedNodes: [],
                removedNodes: [],
            } as unknown as MutationRecord,
        ], {} as MutationObserver);

        expect(animationFrames).toHaveLength(1);
        runAnimationFrames();
        expect(containerEl.style.getPropertyValue('--pa-chat-status-bar-clearance')).toBe('28px');

        const laterUnrelated = body.createDiv({ cls: 'still-not-status-bar' });
        mutationObservers[0].callback([
            {
                type: 'childList',
                target: body,
                addedNodes: [laterUnrelated],
            } as unknown as MutationRecord,
        ], {} as MutationObserver);
        expect(animationFrames).toHaveLength(0);

        await view.onClose();
        expect(mutationObservers[0].disconnect).toHaveBeenCalled();
    });

    it('B-180 skips known chat mutations without hiding a mixed real status bar mutation', async () => {
        const { view, containerEl } = createView({ panelWidth: 900 });
        const body = new MockElement('body');
        type MockMutationObserverInstance = {
            callback: MutationCallback;
            observe: jest.Mock;
            disconnect: jest.Mock;
        };
        const mutationObservers: MockMutationObserverInstance[] = [];
        class MockMutationObserver {
            readonly observe = jest.fn();
            readonly disconnect = jest.fn();

            constructor(readonly callback: MutationCallback) {
                mutationObservers.push(this);
            }
        }
        containerEl.boundingRect = { left: 0, top: 0, right: 900, bottom: 700, width: 900, height: 700 };
        Object.defineProperty(globalThis, 'document', {
            configurable: true,
            value: withMockDomHelpers({ body }),
        });
        Object.defineProperty(globalThis, 'MutationObserver', {
            configurable: true,
            value: MockMutationObserver,
        });

        await view.onOpen();
        const responseDiv = getResponseDiv(view);
        const knownChatChild = responseDiv.createDiv({ cls: 'pa-chat-known-content' });
        const detachedRenderBuffer = new MockElement('div');
        const findStatusBar = jest.fn((selector: string) => (
            selector === '.status-bar' ? walk(detachedRenderBuffer, element => element.classList.contains('status-bar')) : null
        ));
        Object.assign(knownChatChild, { find: findStatusBar });
        Object.assign(detachedRenderBuffer, { find: findStatusBar });
        mutationObservers[0].callback([
            {
                type: 'childList',
                target: responseDiv,
                addedNodes: [knownChatChild],
                removedNodes: [detachedRenderBuffer],
            } as unknown as MutationRecord,
        ], {} as MutationObserver);
        expect(animationFrames).toHaveLength(0);
        expect(findStatusBar).not.toHaveBeenCalled();

        const statusBar = body.createDiv({ cls: 'status-bar' });
        statusBar.boundingRect = { left: 600, top: 672, right: 900, bottom: 700, width: 300, height: 28 };
        mutationObservers[0].callback([
            {
                type: 'childList',
                target: responseDiv,
                addedNodes: [knownChatChild],
                removedNodes: [],
            } as unknown as MutationRecord,
            {
                type: 'childList',
                target: body,
                addedNodes: [statusBar],
                removedNodes: [],
            } as unknown as MutationRecord,
        ], {} as MutationObserver);
        expect(animationFrames).toHaveLength(1);
        runAnimationFrames();
        expect(containerEl.style.getPropertyValue('--pa-chat-status-bar-clearance')).toBe('28px');

        await view.onClose();
        expect(mutationObservers[0].disconnect).toHaveBeenCalled();
    });

    it('reserves keyboard clearance from the mobile visual viewport and disconnects listeners', async () => {
        jest.useFakeTimers();
        const { view, containerEl } = createView({ panelWidth: 430 });
        containerEl.boundingRect = { left: 0, top: 0, right: 430, bottom: 900, width: 430, height: 900 };
        const viewportState = { offsetTop: 0, height: 900 };
        const viewportListeners = new Map<string, Array<() => void>>();
        const visualViewport = {
            get offsetTop() {
                return viewportState.offsetTop;
            },
            get height() {
                return viewportState.height;
            },
            addEventListener: jest.fn((type: string, listener: () => void) => {
                const listeners = viewportListeners.get(type) ?? [];
                listeners.push(listener);
                viewportListeners.set(type, listeners);
            }),
            removeEventListener: jest.fn(),
        } as unknown as VisualViewport;
        Object.defineProperty(globalThis.window, 'visualViewport', {
            configurable: true,
            value: visualViewport,
        });

        await view.onOpen();

        expect(containerEl.style.getPropertyValue('--pa-chat-keyboard-clearance')).toBe('env(keyboard-inset-height, 0px)');
        expect(containerEl.classList.contains('is-keyboard-open')).toBe(false);
        expect(visualViewport.addEventListener).toHaveBeenCalledWith('resize', expect.any(Function));
        expect(visualViewport.addEventListener).toHaveBeenCalledWith('scroll', expect.any(Function));

        viewportState.height = 540;
        viewportListeners.get('resize')?.forEach((listener) => listener());
        runAnimationFrames();

        expect(containerEl.style.getPropertyValue('--pa-chat-keyboard-clearance')).toBe('360px');
        expect(containerEl.style.getPropertyValue('--pa-chat-keyboard-offset')).toBe('-360px');
        expect(containerEl.style.getPropertyValue('--pa-chat-keyboard-accessory-clearance')).toBe('0px');
        expect(containerEl.classList.contains('is-keyboard-open')).toBe(true);
        expect(containerEl.classList.contains('is-keyboard-native-fallback')).toBe(false);

        viewportState.height = 900;
        viewportListeners.get('resize')?.forEach((listener) => listener());
        runAnimationFrames();

        // When JS clearance returns to 0, we hand off to CSS env(keyboard-inset-height)
        // so the browser/WebView bridges the gap before our observers fire on the next show.
        expect(containerEl.style.getPropertyValue('--pa-chat-keyboard-clearance')).toBe('env(keyboard-inset-height, 0px)');
        expect(containerEl.style.getPropertyValue('--pa-chat-keyboard-offset')).toBe('calc(0px - env(keyboard-inset-height, 0px))');
        expect(containerEl.classList.contains('is-keyboard-open')).toBe(false);
        expect(containerEl.classList.contains('is-keyboard-native-fallback')).toBe(false);
        expect(containerEl.style.getPropertyValue('--pa-chat-composer-height')).toBe('0px');
        expect(containerEl.style.getPropertyValue('--pa-chat-keyboard-accessory-clearance')).toBe('0px');

        await view.onClose();

        expect(visualViewport.removeEventListener).toHaveBeenCalledWith('resize', expect.any(Function));
        expect(visualViewport.removeEventListener).toHaveBeenCalledWith('scroll', expect.any(Function));
    });

    it('uses the current native keyboard height across show, hide and reopen without viewport overlap', async () => {
        jest.useFakeTimers();
        const { view, containerEl } = createView({ panelWidth: 430 });
        containerEl.boundingRect = { left: 0, top: 0, right: 430, bottom: 900, width: 430, height: 900 };
        const windowListeners = new Map<string, Array<EventListener>>();
        const windowWithKeyboardEvents = globalThis.window as Omit<typeof globalThis.window, 'addEventListener' | 'removeEventListener'> & {
            innerHeight: number;
            innerWidth: number;
            addEventListener: jest.Mock<(type: string, listener: EventListener) => void>;
            removeEventListener: jest.Mock;
        };
        windowWithKeyboardEvents.innerHeight = 900;
        windowWithKeyboardEvents.innerWidth = 430;
        windowWithKeyboardEvents.addEventListener = jest.fn((type: string, listener: EventListener) => {
            const listeners = windowListeners.get(type) ?? [];
            listeners.push(listener);
            windowListeners.set(type, listeners);
        });
        windowWithKeyboardEvents.removeEventListener = jest.fn();
        Object.assign(globalThis.document, { defaultView: globalThis.window });

        await view.onOpen();

        expect(windowWithKeyboardEvents.addEventListener).toHaveBeenCalledWith('keyboardWillShow', expect.any(Function));

        const chatContainer = getElementByClass(containerEl, 'llm-chat-container');
        chatContainer.boundingRect = { left: 0, top: 0, right: 430, bottom: 605, width: 430, height: 605 };
        const moreControl = getElementByClass(containerEl, 'pa-chat-more-control');
        moreControl.boundingRect = { left: 60, top: 563, right: 370, bottom: 591, width: 310, height: 28 };
        const composerMenu = getElementByClass(containerEl, 'pa-chat-composer-menu');
        composerMenu.boundingRect = { left: 60, top: 239, right: 370, bottom: 551, width: 310, height: 312 };
        getButtonByClass(containerEl, 'pa-chat-more-button').click();
        expect(composerMenu.hidden).toBe(false);
        expect(composerMenu.style.getPropertyValue('--pa-chat-menu-available-height')).toBe('529px');

        // The host has already moved the anchor up when the clearance callback runs.
        moreControl.boundingRect = { left: 60, top: 227, right: 370, bottom: 255, width: 310, height: 28 };
        windowListeners.get('keyboardWillShow')?.forEach((listener) => {
            listener({ detail: { keyboardHeight: 336 } } as Event & { detail: { keyboardHeight: number } });
        });
        runAnimationFrames();

        expect(containerEl.style.getPropertyValue('--pa-chat-keyboard-clearance')).toBe('336px');
        expect(containerEl.style.getPropertyValue('--pa-chat-keyboard-offset')).toBe('-336px');
        expect(containerEl.style.getPropertyValue('--pa-chat-keyboard-accessory-clearance')).toBe('0px');
        expect(containerEl.classList.contains('is-keyboard-open')).toBe(true);
        expect(containerEl.classList.contains('is-keyboard-native-fallback')).toBe(true);
        expect(composerMenu.style.getPropertyValue('--pa-chat-menu-available-height')).toBe('193px');

        windowListeners.get('keyboardWillHide')?.forEach((listener) => {
            listener({} as Event);
        });
        runAnimationFrames();

        // After hide, defer to CSS env(keyboard-inset-height) — the browser fills it back
        // in immediately on the next show, bridging the JS observer latency window.
        expect(containerEl.style.getPropertyValue('--pa-chat-keyboard-clearance')).toBe('env(keyboard-inset-height, 0px)');
        expect(containerEl.style.getPropertyValue('--pa-chat-keyboard-offset')).toBe('calc(0px - env(keyboard-inset-height, 0px))');
        expect(containerEl.style.getPropertyValue('--pa-chat-keyboard-accessory-clearance')).toBe('0px');
        expect(containerEl.classList.contains('is-keyboard-open')).toBe(false);
        expect(containerEl.classList.contains('is-keyboard-native-fallback')).toBe(false);

        windowListeners.get('keyboardWillShow')?.forEach((listener) => {
            listener({ keyboardHeight: 250 } as Event & { keyboardHeight: number });
        });
        runAnimationFrames();
        expect(containerEl.style.getPropertyValue('--pa-chat-keyboard-clearance')).toBe('250px');
        expect(containerEl.style.getPropertyValue('--pa-chat-keyboard-offset')).toBe('-250px');
        expect(containerEl.style.getPropertyValue('--pa-chat-keyboard-accessory-clearance')).toBe('0px');

        await view.onClose();

        expect(windowWithKeyboardEvents.removeEventListener).toHaveBeenCalledWith('keyboardWillShow', expect.any(Function));
        expect(windowWithKeyboardEvents.removeEventListener).toHaveBeenCalledWith('keyboardWillHide', expect.any(Function));
    });

    it('keeps native fallback active when the visual viewport only matches native keyboard height', async () => {
        jest.useFakeTimers();
        const { view, containerEl } = createView({ panelWidth: 430 });
        containerEl.boundingRect = { left: 0, top: 0, right: 430, bottom: 900, width: 430, height: 900 };
        const viewportState = { offsetTop: 0, height: 900 };
        const viewportListeners = new Map<string, Array<() => void>>();
        const visualViewport = {
            get offsetTop() {
                return viewportState.offsetTop;
            },
            get height() {
                return viewportState.height;
            },
            addEventListener: jest.fn((type: string, listener: () => void) => {
                const listeners = viewportListeners.get(type) ?? [];
                listeners.push(listener);
                viewportListeners.set(type, listeners);
            }),
            removeEventListener: jest.fn(),
        } as unknown as VisualViewport;
        Object.defineProperty(globalThis.window, 'visualViewport', {
            configurable: true,
            value: visualViewport,
        });
        const windowListeners = new Map<string, Array<EventListener>>();
        const windowWithKeyboardEvents = globalThis.window as Omit<typeof globalThis.window, 'addEventListener' | 'removeEventListener'> & {
            innerHeight: number;
            innerWidth: number;
            addEventListener: jest.Mock<(type: string, listener: EventListener) => void>;
            removeEventListener: jest.Mock;
        };
        windowWithKeyboardEvents.innerHeight = 900;
        windowWithKeyboardEvents.innerWidth = 430;
        windowWithKeyboardEvents.addEventListener = jest.fn((type: string, listener: EventListener) => {
            const listeners = windowListeners.get(type) ?? [];
            listeners.push(listener);
            windowListeners.set(type, listeners);
        });
        windowWithKeyboardEvents.removeEventListener = jest.fn();

        await view.onOpen();

        viewportState.height = 564;
        windowListeners.get('keyboardWillShow')?.forEach((listener) => {
            listener({ detail: { keyboardHeight: 336 } } as Event & { detail: { keyboardHeight: number } });
        });
        runAnimationFrames();

        expect(containerEl.style.getPropertyValue('--pa-chat-keyboard-clearance')).toBe('336px');
        expect(containerEl.style.getPropertyValue('--pa-chat-keyboard-accessory-clearance')).toBe('0px');
        expect(containerEl.classList.contains('is-keyboard-open')).toBe(true);
        expect(containerEl.classList.contains('is-keyboard-native-fallback')).toBe(true);

        viewportState.height = 600;
        viewportListeners.get('resize')?.forEach((listener) => listener());
        runAnimationFrames();

        expect(containerEl.style.getPropertyValue('--pa-chat-keyboard-clearance')).toBe('336px');
        expect(containerEl.style.getPropertyValue('--pa-chat-keyboard-accessory-clearance')).toBe('0px');
        expect(containerEl.classList.contains('is-keyboard-open')).toBe(true);
        expect(containerEl.classList.contains('is-keyboard-native-fallback')).toBe(true);

        viewportState.height = 508;
        viewportListeners.get('resize')?.forEach((listener) => listener());
        runAnimationFrames();

        expect(containerEl.style.getPropertyValue('--pa-chat-keyboard-clearance')).toBe('392px');
        expect(containerEl.style.getPropertyValue('--pa-chat-keyboard-accessory-clearance')).toBe('0px');
        expect(containerEl.classList.contains('is-keyboard-open')).toBe(true);
        expect(containerEl.classList.contains('is-keyboard-native-fallback')).toBe(false);

        await view.onClose();
    });

    it('keeps native clearance until the chat view has resized above the keyboard', async () => {
        jest.useFakeTimers();
        const { view, containerEl } = createView({ panelWidth: 430 });
        containerEl.boundingRect = { left: 0, top: 0, right: 430, bottom: 900, width: 430, height: 900 };
        const windowListeners = new Map<string, Array<EventListener>>();
        const windowWithKeyboardEvents = globalThis.window as Omit<typeof globalThis.window, 'addEventListener' | 'removeEventListener'> & {
            innerHeight: number;
            innerWidth: number;
            addEventListener: jest.Mock<(type: string, listener: EventListener) => void>;
            removeEventListener: jest.Mock;
        };
        windowWithKeyboardEvents.innerHeight = 900;
        windowWithKeyboardEvents.innerWidth = 430;
        windowWithKeyboardEvents.addEventListener = jest.fn((type: string, listener: EventListener) => {
            const listeners = windowListeners.get(type) ?? [];
            listeners.push(listener);
            windowListeners.set(type, listeners);
        });
        windowWithKeyboardEvents.removeEventListener = jest.fn();

        await view.onOpen();

        windowListeners.get('keyboardWillShow')?.forEach((listener) => {
            listener({ keyboardHeight: 336 } as Event & { keyboardHeight: number });
        });
        runAnimationFrames();
        expect(containerEl.style.getPropertyValue('--pa-chat-keyboard-clearance')).toBe('336px');
        expect(containerEl.style.getPropertyValue('--pa-chat-keyboard-accessory-clearance')).toBe('0px');
        expect(containerEl.classList.contains('is-keyboard-native-fallback')).toBe(true);

        windowWithKeyboardEvents.innerHeight = 560;
        windowListeners.get('resize')?.forEach((listener) => listener({} as Event));
        runAnimationFrames();

        expect(containerEl.style.getPropertyValue('--pa-chat-keyboard-clearance')).toBe('340px');
        expect(containerEl.style.getPropertyValue('--pa-chat-keyboard-offset')).toBe('-340px');
        expect(containerEl.style.getPropertyValue('--pa-chat-keyboard-accessory-clearance')).toBe('0px');
        expect(containerEl.classList.contains('is-keyboard-open')).toBe(true);
        expect(containerEl.classList.contains('is-keyboard-native-fallback')).toBe(true);

        containerEl.boundingRect = { left: 0, top: 0, right: 430, bottom: 560, width: 430, height: 560 };
        windowListeners.get('resize')?.forEach((listener) => listener({} as Event));
        runAnimationFrames();

        expect(containerEl.style.getPropertyValue('--pa-chat-keyboard-clearance')).toBe('0px');
        expect(containerEl.style.getPropertyValue('--pa-chat-keyboard-offset')).toBe('0px');
        expect(containerEl.style.getPropertyValue('--pa-chat-keyboard-accessory-clearance')).toBe('0px');
        expect(containerEl.classList.contains('is-keyboard-open')).toBe(true);
        expect(containerEl.classList.contains('is-keyboard-native-fallback')).toBe(false);

        windowListeners.get('keyboardWillHide')?.forEach((listener) => {
            listener({} as Event);
        });
        runAnimationFrames();

        expect(containerEl.style.getPropertyValue('--pa-chat-keyboard-clearance')).toBe('env(keyboard-inset-height, 0px)');
        expect(containerEl.style.getPropertyValue('--pa-chat-keyboard-offset')).toBe('calc(0px - env(keyboard-inset-height, 0px))');
        expect(containerEl.classList.contains('is-keyboard-open')).toBe(false);
        expect(containerEl.classList.contains('is-keyboard-native-fallback')).toBe(false);
        expect(containerEl.style.getPropertyValue('--pa-chat-composer-height')).toBe('0px');
        expect(containerEl.style.getPropertyValue('--pa-chat-keyboard-accessory-clearance')).toBe('0px');

        await view.onClose();
    });

    it('hands keyboard layout to Capacitor via setResizeMode body mode when the plugin is available', async () => {
        const { view } = createView({ panelWidth: 430 });
        const setResizeMode = jest.fn<(options: { mode: string }) => Promise<void>>(() => Promise.resolve());
        const addListener = jest.fn<(eventName: string, listener: (info: unknown) => void) => Promise<{ remove: () => Promise<void> }>>(
            () => Promise.resolve({ remove: () => Promise.resolve() }),
        );
        (globalThis.window as typeof globalThis.window & {
            Capacitor?: { Plugins?: { Keyboard?: unknown } };
        }).Capacitor = {
            Plugins: {
                Keyboard: { addListener, setResizeMode },
            },
        };

        await view.onOpen();

        expect(setResizeMode).toHaveBeenCalledWith({ mode: 'body' });
        expect(addListener).toHaveBeenCalledWith('keyboardWillShow', expect.any(Function));
        expect(addListener).toHaveBeenCalledWith('keyboardWillHide', expect.any(Function));

        await view.onClose();

        delete (globalThis.window as typeof globalThis.window & { Capacitor?: unknown }).Capacitor;
    });

    it('leaves direct textarea focus native while priming touch input elsewhere', async () => {
        const { view, containerEl } = createView();
        const documentWithFocus = { activeElement: null as MockElement | null };
        Object.defineProperty(globalThis, 'document', {
            configurable: true,
            value: withMockDomHelpers(documentWithFocus),
        });
        await view.onOpen();

        const composerRow = getElementByClass(containerEl, 'pa-chat-composer-row');
        const textArea = getTextArea(containerEl);
        const memoryChip = getButtonByClass(containerEl, 'pa-chat-memory-chip');
        const moreButton = getButtonByClass(containerEl, 'pa-chat-more-button');

        composerRow.dispatchEvent('pointerdown', {
            target: memoryChip,
            defaultPrevented: false,
        });

        expect(documentWithFocus.activeElement).toBeNull();

        composerRow.dispatchEvent('click', {
            target: moreButton,
            defaultPrevented: false,
        });

        expect(documentWithFocus.activeElement).toBeNull();

        composerRow.dispatchEvent('pointerdown', {
            target: textArea,
            defaultPrevented: false,
        });

        expect(documentWithFocus.activeElement).toBeNull();

        documentWithFocus.activeElement = null;
        composerRow.dispatchEvent('touchstart', {
            target: textArea,
            defaultPrevented: false,
        });

        expect(documentWithFocus.activeElement).toBeNull();

        documentWithFocus.activeElement = null;
        composerRow.dispatchEvent('click', {
            target: composerRow,
            defaultPrevented: false,
        });

        expect(documentWithFocus.activeElement).toBe(textArea);
    });

    it('adds a specific assistant message to the editor from its message menu', async () => {
        const { view, containerEl, editor } = createView({ withMarkdownLeaf: true });
        await view.onOpen();

        getTextArea(containerEl).value = 'first prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].onChunk('first answer');
        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();

        getTextArea(containerEl).value = 'second prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[1].onChunk('second answer');
        streamCalls[1].resolve();
        await flushPromises();
        await flushPromises();

        const addButtons = getButtonsByClass(containerEl, 'add-to-editor-message-button');
        const composerActions = getElementByClass(containerEl, 'pa-chat-composer-actions');
        expect(addButtons).toHaveLength(2);
        expect(getButtonsByText(composerActions, 'Add to Editor')).toHaveLength(0);
        addButtons[0].click();
        await flushPromises();

        expect(editor.replaceRange).toHaveBeenCalledWith('first answer', { line: 0, ch: 0 });
    });

    it('keeps verified Memory references as a rendered callout', async () => {
        mockRenderedMemoryCallout();
        const { view, containerEl } = createView();
        await view.onOpen();

        const answer = [
            'answer from memory',
            '',
            '---',
            '> [!personal-assistant-ai]- Memory references',
            '>',
            '> 1. [[memory/trusted.md]]',
        ].join('\n');
        getTextArea(containerEl).value = 'memory prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].options.onTurnMetadata?.({
            hasMemoryContent: true,
            allowedMemorySourcePaths: ['memory/trusted.md'],
        });
        streamCalls[0].onChunk(answer);
        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();

        expect(getElementsByClass(containerEl, 'pa-chat-source-bar')).toHaveLength(0);
        expect(allText(containerEl)).not.toContain('Memory used');
        expect(allText(containerEl)).toContain('Memory references');
        expect(getElementsByClass(containerEl, 'callout')).toHaveLength(1);
        expect(getLinkByText(containerEl, 'memory/trusted.md').getAttribute('data-href')).toBe('memory/trusted.md');
    });

    it('renders Context Used separately from strict Memory references', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'context prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].options.onTurnMetadata?.({
            hasMemoryContent: true,
            allowedMemorySourcePaths: ['0.unsorted/Dog.md'],
            contextUsed: [
                {
                    category: 'memory',
                    label: 'Selected Memory',
                    detail: '1 selected note',
                    sources: [{ path: '0.unsorted/Dog.md' }],
                    citationEligible: true,
                },
                {
                    category: 'current-note',
                    label: 'Current note',
                    detail: 'Read-only current note context',
                    sources: [{ path: 'notes/current.md' }],
                    citationEligible: false,
                },
            ],
        });
        streamCalls[0].onChunk('answer without citation block');
        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();

        const text = allText(containerEl);
        expect(text).toContain('Context Used');
        expect(text).toContain('Selected Memory');
        expect(text).toContain('Current note');
        expect(text).toContain('Dog');
        expect(text).toContain('current');
        expect(text).toContain('Eligible for Memory references');
        expect(text).toContain('Not a Memory reference');
        expect(text).not.toContain('0.unsorted/Dog.md');
        expect(text).not.toContain('notes/current.md');
        expect(getElementsByClass(containerEl, 'pa-chat-source-bar')).toHaveLength(0);
    });

    it('shows unavailable Memory as status-only context instead of citation-eligible context', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'memory unavailable prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].options.onTurnMetadata?.({
            hasMemoryContent: false,
            allowedMemorySourcePaths: [],
            contextUsed: [{
                category: 'memory',
                label: 'Selected Memory',
                detail: '0 selected notes',
                sources: [],
                citationEligible: false,
                statusOnly: true,
            }],
        });
        streamCalls[0].onChunk('Memory from notes was unavailable.');
        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();

        const text = allText(containerEl);
        expect(text).toContain('Context Used');
        expect(text).toContain('Selected Memory');
        expect(text).toContain('0 selected notes');
        expect(text).toContain('Status only');
        expect(text).not.toContain('Eligible for Memory references');
        expect(getElementsByClass(containerEl, 'pa-chat-source-bar')).toHaveLength(0);
    });

    it('opens the exact Saved understanding Settings target from Context Used', async () => {
        const { view, containerEl, plugin } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'context prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].options.onTurnMetadata?.({
            hasMemoryContent: true,
            allowedMemorySourcePaths: [],
            contextUsed: [{
                category: 'memory',
                label: 'Saved understanding',
                statusOnly: true,
                memoryClaimId: 'claim-exact-42',
                memoryEffect: 'future_answers',
                memorySource: 'interactions',
                memoryScope: 'current_vault',
            }],
        });
        streamCalls[0].onChunk('answer from governed Memory');
        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();

        getButtonByText(containerEl, 'Saved understanding').click();

        expect(plugin.openMemorySettings).toHaveBeenCalledTimes(1);
        expect(plugin.openMemorySettings).toHaveBeenCalledWith('claim-exact-42');
        expect(allText(containerEl)).toContain('Used to shape this answer');
        expect(allText(containerEl)).toContain('From your interactions');
        expect(allText(containerEl)).toContain('Current vault');
        expect(allText(containerEl)).toContain('Personalization context, not a note citation');
        expect(allText(containerEl)).not.toContain('Status only');
    });

    it('opens the exact pending Memory request from a delivered remember receipt', async () => {
        const { view, containerEl, plugin } = createView();
        const request = { action: 'remember', status: 'needs_confirmation', queueItemId: 'handoff-candidate' };
        Object.assign(plugin, { hasPendingMemoryReview: (id: string) => id === request.queueItemId });
        await view.onOpen();
        view.prefillComposer('Remember our handoff rule.');
        getElementByClass(containerEl, 'send-button-visible').click();
        await flushPromises();
        const call = streamCalls[0];
        emitCanonical(call, canonicalEvent({ type: 'agent_start' }));
        emitCanonical(call, canonicalEvent({ type: 'turn_start' }));
        const evidence = buildMemoryManagementEvidence({ tool: 'manage_memory', operation: 'action',
            stateFingerprint: 'handoff-queue', request, content: { kind: 'memory-action', ...request } });
        emitCanonical(call, canonicalEvent({ type: 'message_end', message: toolResultMessage('receipt', {
            toolName: 'manage_memory', content: { promptText: '', includeInNextPrompt: true,
                metadata: { memoryManagementContractVersion: 1, memoryManagementEvidence: evidence } },
        }) }));
        emitCanonical(call, canonicalEvent({ type: 'message_end',
            message: assistantMessage('answer', [{ type: 'text', text: 'This request is waiting for review.' }]) }));
        emitCanonical(call, canonicalEvent({ type: 'turn_end', status: 'completed' }));
        emitCanonical(call, canonicalEvent({ type: 'agent_end', status: 'completed' }));
        call.resolve();
        await waitForTurnCompletion(view);
        getButtonByText(containerEl, 'Review memory').click();
        expect(plugin.openMemorySettings).toHaveBeenCalledWith(request.queueItemId);
        await view.onClose();
    });

    it('opens a post-save insight review from its answer, including after reopening the chat', async () => {
        const manager = new ChatHistoryManager({ store: new MemoryChatHistoryStore(), generateId: () => 'insight-chat' });
        const first = createView({ chatHistoryManager: manager });
        const queueId = 'pending-handoff-observation';
        const reviews = new Map([['other-run', ['unrelated-review']]]);
        Object.assign(first.plugin, {
            getPendingInsightReviewsByRun: () => new Map(reviews),
            hasPendingMemoryReview: (id: string) => Array.from(reviews.values()).some(ids => ids.includes(id)),
        });
        await first.view.onOpen();
        first.view.prefillComposer('Plan the handoff.');
        getElementByClass(first.containerEl, 'send-button-visible').click();
        await flushPromises();
        const call = streamCalls[0];
        emitCanonical(call, canonicalEvent({ type: 'agent_start' }));
        emitCanonical(call, canonicalEvent({ type: 'turn_start' }));
        emitCanonical(call, canonicalEvent({ type: 'message_end',
            message: assistantMessage('answer', [{ type: 'text', text: 'Here is the handoff plan.' }]) }));
        emitCanonical(call, canonicalEvent({ type: 'turn_end', status: 'completed' }));
        emitCanonical(call, canonicalEvent({ type: 'agent_end', status: 'completed' }));
        call.resolve();
        await waitForTurnCompletion(first.view);
        expect(getButtonsByText(first.containerEl, 'Review memory')).toHaveLength(0);

        reviews.set('run_ui_1', [queueId]);
        await first.emitSettingsChanged();
        const [review] = getButtonsByText(first.containerEl, 'Review memory');
        expect(review.getAttribute('data-pa-memory-review')).toBe(queueId);
        await first.view.onClose();

        const reopened = siblingView(first);
        await reopened.view.onOpen();
        for (let i = 0; i < 8 && !reopened.view.chatHistory.length; i++) await flushPromises();
        await yieldToRestoreScheduler();
        const restored = getButtonsByText(reopened.containerEl, 'Review memory');
        expect(restored).toHaveLength(1);
        restored[0].click();
        expect(first.plugin.openMemorySettings).toHaveBeenCalledWith(queueId);
        reviews.delete('run_ui_1');
        await first.emitSettingsChanged();
        expect(getButtonsByText(reopened.containerEl, 'Review memory')).toHaveLength(0);
        await reopened.view.onClose();
    });

    it('links only the saved insight mentioned in the delivered canonical answer', async () => {
        const { view, containerEl, plugin } = createView();
        await view.onOpen();
        view.prefillComposer('安排下次跨团队交接');
        getElementByClass(containerEl, 'send-button-visible').click();
        await flushPromises();
        const call = streamCalls[0];
        emitCanonical(call, canonicalEvent({ type: 'agent_start' }));
        emitCanonical(call, canonicalEvent({ type: 'turn_start' }));
        call.options.onTurnMetadata?.({
            hasMemoryContent: true, allowedMemorySourcePaths: [],
            availableInsightMentions: ['one', 'two'].map(id => ({
                claimId: `claim-${id}`, revisionId: `rev-${id}`, mentionId: `PA-insight:rev-${id}`,
            })),
        });
        const answer = '之前的交接等过审批（两天），这次可以先核实。（PA-insight:rev-two）';
        call.onChunk(answer);
        emitCanonical(call, canonicalEvent({ type: 'message_end',
            message: assistantMessage('answer', [{ type: 'text', text: answer }]) }));
        emitCanonical(call, canonicalEvent({ type: 'turn_end', status: 'completed' }));
        emitCanonical(call, canonicalEvent({ type: 'agent_end', status: 'completed' }));
        call.resolve();
        await waitForTurnCompletion(view);
        expect(view.chatHistory[1].content).toBe('之前的交接等过审批（两天），这次可以先核实。');
        expect(view.chatHistory[1].memoryMetadata?.insightMentions).toEqual([
            { claimId: 'claim-two', revisionId: 'rev-two' },
        ]);
        getButtonByText(containerEl, 'Saved understanding').click();
        expect(plugin.openMemorySettings).toHaveBeenCalledWith('claim-two');
        await view.onClose();
    });

    it('keeps the rendered Memory references callout when metadata arrives after the final chunk', async () => {
        mockRenderedMemoryCallout();
        const { view, containerEl } = createView();
        await view.onOpen();

        const answer = [
            'answer from late memory metadata',
            '',
            '---',
            '> [!personal-assistant-ai]- Memory references',
            '>',
            '> 1. [[memory/late.md]]',
        ].join('\n');
        getTextArea(containerEl).value = 'late memory prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].onChunk(answer);
        await flushPromises();
        await flushPromises();
        runAnimationFrames();
        await flushPromises();

        expect(getElementsByClass(containerEl, 'pa-chat-source-bar')).toHaveLength(0);
        expect(allText(containerEl)).toContain('Memory references');

        streamCalls[0].options.onTurnMetadata?.({
            hasMemoryContent: true,
            allowedMemorySourcePaths: ['memory/late.md'],
        });
        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();

        expect(view.chatHistory.map(({ hostProvenance: _provenance, runSourceSelection: _selection, inputLineage: _lineage, ...message }) => message)).toEqual([
            { role: 'user', content: 'late memory prompt' },
            { role: 'assistant', content: answer },
        ]);
        expect(getElementsByClass(containerEl, 'pa-chat-source-bar')).toHaveLength(0);
        expect(allText(containerEl)).not.toContain('Memory used');
        expect(allText(containerEl)).toContain('Memory references');
        const callout = getElementByClass(containerEl, 'callout');
        expect(callout.getAttribute('data-callout')).toBe('personal-assistant-ai');
        expect(getElementByClass(callout, 'internal-link').getAttribute('data-href')).toBe('memory/late.md');
    });

    it.each(['#work', '#项目', '#项目/工作'])('opens native tag search for %s after live and final rendering', async tagName => {
        const { view, containerEl, app } = createView();
        const openGlobalSearch = jest.fn();
        Object.assign(app, { internalPlugins: { getEnabledPluginById: jest.fn(() => ({ openGlobalSearch })) } });
        (MarkdownRenderer.render as unknown as jest.Mock<(app: unknown, markdown: string, el: MockElement) => void>).mockImplementation((_app, markdown, el) => {
            el.setText(markdown);
            if (markdown.includes(tagName)) el.createEl('a', { cls: 'tag', text: tagName, attr: { href: tagName } });
        });
        await view.onOpen();
        getTextArea(containerEl).value = 'show tags';
        void getButtonByText(containerEl, 'Ask').click();
        await waitForStreamCallCount(streamCalls, 1);
        streamCalls[0].onChunk(tagName);
        await flushPromises();

        const click = () => getLinkByText(containerEl, tagName).dispatchEvent('click', {
            button: 0, preventDefault: jest.fn(), stopPropagation: jest.fn(),
        });
        click();
        expect(openGlobalSearch).toHaveBeenCalledTimes(1);
        expect(openGlobalSearch).toHaveBeenLastCalledWith(`tag:${tagName}`);

        streamCalls[0].onChunk(`${tagName} updated`);
        streamCalls[0].resolve();
        await waitForTurnCompletion(view);
        click();
        expect(openGlobalSearch).toHaveBeenCalledTimes(2);
        expect(openGlobalSearch).toHaveBeenLastCalledWith(`tag:${tagName}`);
        expect(app.workspace.openLinkText).not.toHaveBeenCalled();
    });

    it('leaves native embedded tags and non-tag anchors with their own interaction owners', () => {
        const { view, app } = createView();
        const openGlobalSearch = jest.fn();
        Object.assign(app, { internalPlugins: { getEnabledPluginById: () => ({ openGlobalSearch }) } });
        const outerPreview = new MockElement('div');
        outerPreview.classList.add('markdown-preview-view');
        const buffer = outerPreview.createDiv();
        const ownTag = buffer.createEl('a', { cls: 'tag', text: '#own' });
        const nestedTags = ['markdown-preview-view', 'bases-view'].map(cls => {
            const nested = buffer.createDiv({ cls });
            return nested.createEl('a', { cls: 'tag', text: '#embedded' });
        });
        const ordinaryAnchor = buffer.createEl('a', { text: '#heading', attr: { href: '#heading' } });
        buffer.createEl('code', { text: '#code' });

        view['updateClickableLink'](buffer as unknown as HTMLElement);
        ownTag.dispatchEvent('click', { button: 0, preventDefault: jest.fn() });
        expect(openGlobalSearch).toHaveBeenCalledTimes(1);
        expect(openGlobalSearch).toHaveBeenCalledWith('tag:#own');
        for (const node of [...nestedTags, ordinaryAnchor]) expect(node.listeners.get('click')).toBeUndefined();
    });

    it('matches native tag activation and reads Search availability at click time', () => {
        const { view, app } = createView();
        const openGlobalSearch = jest.fn();
        const getEnabledPluginById = jest.fn<(id: string) => { openGlobalSearch: typeof openGlobalSearch } | null>(() => null);
        Object.assign(app, { internalPlugins: { getEnabledPluginById } });
        const buffer = new MockElement('div');
        const tag = buffer.createEl('a', { cls: 'tag', text: '#Topic/Subtopic' });
        view['updateClickableLink'](buffer as unknown as HTMLElement);

        const ignoredEvent = { button: 1, preventDefault: jest.fn() };
        tag.dispatchEvent('click', ignoredEvent);
        expect(ignoredEvent.preventDefault).not.toHaveBeenCalled();
        expect(getEnabledPluginById).not.toHaveBeenCalled();
        expect(() => tag.dispatchEvent('click', { button: 0, preventDefault: jest.fn() })).not.toThrow();
        expect(openGlobalSearch).not.toHaveBeenCalled();

        getEnabledPluginById.mockReturnValue({ openGlobalSearch });
        tag.dispatchEvent('click', { button: 0, ctrlKey: true, preventDefault: jest.fn() });
        expect(getEnabledPluginById).toHaveBeenLastCalledWith('global-search');
        expect(openGlobalSearch).toHaveBeenCalledTimes(1);
        expect(openGlobalSearch).toHaveBeenCalledWith('tag:#Topic/Subtopic');
        expect(app.workspace.openLinkText).not.toHaveBeenCalled();
    });

    it('keeps the original Memory Markdown for editor insertion and opens its reference in a new tab', async () => {
        mockRenderedMemoryCallout();
        const { view, containerEl, app, editor } = createView({ withMarkdownLeaf: true });
        await view.onOpen();

        const answer = [
            'answer from memory',
            '',
            '---',
            '> [!personal-assistant-ai]- Memory references',
            '>',
            '> 1. [[memory/trusted.md]]',
        ].join('\n');
        getTextArea(containerEl).value = 'memory prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].options.onTurnMetadata?.({
            hasMemoryContent: true,
            allowedMemorySourcePaths: ['memory/trusted.md'],
        });
        streamCalls[0].onChunk(answer);
        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();

        const event = {
            preventDefault: jest.fn(),
            stopPropagation: jest.fn(),
            metaKey: false,
            ctrlKey: false,
        };
        getLinkByText(containerEl, 'memory/trusted.md').dispatchEvent('click', event);
        await flushPromises();

        expect(event.preventDefault).toHaveBeenCalledTimes(1);
        expect(event.stopPropagation).toHaveBeenCalledTimes(1);
        expect(app.workspace.setActiveLeaf).not.toHaveBeenCalled();
        expect(app.workspace.openLinkText).toHaveBeenCalledWith('memory/trusted.md', '0.unsorted/Dog.md', 'tab');

        getButtonByClass(containerEl, 'add-to-editor-message-button').click();
        await flushPromises();
        expect(editor.replaceRange).toHaveBeenCalledWith(answer, { line: 0, ch: 0 });
    });

    it('opens Memory reference note links in a new tab when no Markdown leaf is available', async () => {
        mockRenderedMemoryCallout();
        const { view, containerEl, app } = createView();
        await view.onOpen();

        const answer = [
            'answer from memory',
            '',
            '---',
            '> [!personal-assistant-ai]- Memory references',
            '>',
            '> 1. [[memory/trusted.md]]',
        ].join('\n');
        getTextArea(containerEl).value = 'memory prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].onChunk(answer);
        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();

        getLinkByText(containerEl, 'memory/trusted.md').dispatchEvent('click', {
            preventDefault: jest.fn(),
            stopPropagation: jest.fn(),
            metaKey: false,
            ctrlKey: false,
        });
        await flushPromises();

        expect(app.workspace.setActiveLeaf).not.toHaveBeenCalled();
        expect(app.workspace.openLinkText).toHaveBeenCalledWith('memory/trusted.md', '', 'tab');
    });

    it('keeps the rendered callout when Memory references are not from allowed sources', async () => {
        mockRenderedMemoryCallout();
        const { view, containerEl } = createView();
        await view.onOpen();

        const answer = [
            'answer with unsafe source',
            '',
            '---',
            '> [!personal-assistant-ai]- Memory references',
            '>',
            '> 1. [[notes/current.md]]',
        ].join('\n');
        getTextArea(containerEl).value = 'memory prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].options.onTurnMetadata?.({
            hasMemoryContent: true,
            allowedMemorySourcePaths: ['memory/trusted.md'],
        });
        streamCalls[0].onChunk(answer);
        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();

        expect(getElementsByClass(containerEl, 'pa-chat-source-bar')).toHaveLength(0);
        expect(allText(containerEl)).toContain('Memory references');
    });

    it('keeps the rendered references content without source-bar transformation', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        const answer = [
            'answer with normal fallback',
            '',
            '---',
            '> [!personal-assistant-ai]- Memory references',
            '>',
            '> 1. [[memory/trusted.md]]',
        ].join('\n');
        getTextArea(containerEl).value = 'memory prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].options.onTurnMetadata?.({
            hasMemoryContent: true,
            allowedMemorySourcePaths: ['memory/trusted.md'],
        });
        streamCalls[0].onChunk(answer);
        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();

        expect(getElementsByClass(containerEl, 'pa-chat-source-bar')).toHaveLength(0);
        expect(allText(containerEl)).toContain('Memory references');
    });

    it('exposes composer More menu actions and technical Memory status', async () => {
        const { view, containerEl, plugin, app } = createView();
        await view.onOpen();

        const notices = (Notice as unknown as { messages: Array<{ message: unknown }> }).messages;
        const previousNoticeCount = notices.length;
        const target = getChatNotificationTarget(plugin);
        const writeText = globalThis.navigator.clipboard.writeText as jest.MockedFunction<(text: string) => Promise<void>>;
        const moreButton = getButtonByClass(containerEl, 'pa-chat-more-button');
        const composerMenu = getElementByClass(containerEl, 'pa-chat-composer-menu');
        expect(composerMenu.hidden).toBe(true);
        expect(getButtonsByText(composerMenu, 'Add original from Files')).toHaveLength(0);
        expect(getButtonsByText(composerMenu, 'Add image from vault')).toHaveLength(0);
        expect(getButtonsByText(composerMenu, 'Manage saved originals')).toHaveLength(0);

        moreButton.click();
        expect(composerMenu.hidden).toBe(false);
        expect(moreButton.getAttribute('aria-expanded')).toBe('true');

        getButtonByText(composerMenu, 'Copy conversation').click();
        await flushPromises();
        expect(writeText).toHaveBeenCalledTimes(1);
        expect(composerMenu.hidden).toBe(true);
        expect(moreButton.getAttribute('aria-expanded')).toBe('false');
        expect(visibleChatNotificationByText(containerEl, 'Conversation copied')).not.toHaveLength(0);
        expect(notices.slice(previousNoticeCount).some((notice) => String(notice.message).includes('Conversation copied'))).toBe(false);

        moreButton.click();
        expect(composerMenu.hidden).toBe(false);
        const memoryStatusButton = getButtonByText(containerEl, 'Show Memory Status');
        const memoryStatusIcon = getElementByClass(memoryStatusButton, 'pa-chat-menu-item-icon');
        const memoryStatusText = getElementByClass(memoryStatusButton, 'pa-chat-menu-item-text');
        expect(memoryStatusText.textContent).toBe('Show Memory Status');
        expect(memoryStatusButton.getAttribute('title')).toBe(memoryStatusText.textContent);
        expect(memoryStatusButton.children).toEqual([memoryStatusIcon, memoryStatusText]);
        memoryStatusButton.click();
        expect(plugin.memoryStatus.showTechnicalStatus).toHaveBeenCalledTimes(1);
        expect(plugin.memoryStatus.showTechnicalStatus).toHaveBeenCalledWith(target, 'status');
        expect(composerMenu.hidden).toBe(true);
        expect(moreButton.getAttribute('aria-expanded')).toBe('false');

        moreButton.click();
        expect(composerMenu.hidden).toBe(false);

        getButtonByText(composerMenu, 'Open settings').click();
        expect(app.setting.open).toHaveBeenCalledTimes(1);
        expect(app.setting.openTabById).toHaveBeenCalledWith('personal-assistant');
        expect(plugin.openMemorySettings).not.toHaveBeenCalled();
    });

    it('keeps Chat notices local, concurrent, timed and scoped to the view target', async () => {
        jest.useFakeTimers();
        try {
            const { view, containerEl, plugin } = createView();
            const target = getChatNotificationTarget(plugin);
            const notices = (Notice as unknown as { messages: Array<{ message: unknown }> }).messages;
            const initialNoticeCount = notices.length;

            expect(target.notify('Before open', 3000)).toBe(false);
            await view.onOpen();
            expect(plugin.createChatService).toHaveBeenCalledTimes(1);
            expect(target.notify('Long provider disclosure', 12000)).toBe(true);
            expect(target.notify('Default warning')).toBe(true);
            expect(target.notify('Copied', 3000)).toBe(true);

            expect(getElementsByClass(containerEl, 'pa-chat-notification-area')).toHaveLength(1);
            expect(getVisibleChatNotifications(containerEl)).toHaveLength(3);
            const shortNotice = getElementsByClass(containerEl, 'pa-chat-notification--short')[0];
            expect(shortNotice.getAttribute('role')).toBe('status');
            expect(shortNotice.getAttribute('aria-live')).toBe('polite');
            expect(allText(shortNotice)).toContain('Copied');

            jest.advanceTimersByTime(1000);
            expect(target.notify('Copied', 3000)).toBe(true);
            jest.advanceTimersByTime(2999);
            expect(getVisibleChatNotifications(containerEl)).toHaveLength(3);
            jest.advanceTimersByTime(1);
            expect(visibleChatNotificationByText(containerEl, 'Copied')).toHaveLength(0);
            expect(visibleChatNotificationByText(containerEl, 'Default warning')).toHaveLength(1);
            expect(visibleChatNotificationByText(containerEl, 'Long provider disclosure')).toHaveLength(1);
            jest.advanceTimersByTime(1000);
            expect(visibleChatNotificationByText(containerEl, 'Default warning')).toHaveLength(0);
            expect(visibleChatNotificationByText(containerEl, 'Long provider disclosure')).toHaveLength(1);
            jest.advanceTimersByTime(6999);
            expect(visibleChatNotificationByText(containerEl, 'Long provider disclosure')).toHaveLength(1);
            jest.advanceTimersByTime(1);
            expect(getVisibleChatNotifications(containerEl)).toHaveLength(0);
            expect(notices.slice(initialNoticeCount)).toHaveLength(0);

            await view.onClose();
            expect(target.notify('After close', 3000)).toBe(false);
            expect(getElementsByClass(containerEl, 'pa-chat-notification-area')).toHaveLength(0);
        } finally {
            jest.useRealTimers();
        }
    });

    it('moves timed Chat notices to a new window without resetting their deadline', async () => {
        const oldWindow = {
            setTimeout: jest.fn<Window['setTimeout']>(() => 1),
            clearTimeout: jest.fn(),
        };
        const newWindow = {
            setTimeout: jest.fn<Window['setTimeout']>(() => 2),
            clearTimeout: jest.fn(),
        };
        const documentElement = { clientWidth: 1000, clientHeight: 800 };
        const oldDocument = {
            documentElement,
            defaultView: oldWindow,
            createElement: (tagName: string) => new MockElement(tagName),
        } as unknown as Document;
        const newDocument = { documentElement, defaultView: newWindow } as unknown as Document;
        const { view, containerEl, plugin, emitWorkspaceEvent } = createView();
        const target = getChatNotificationTarget(plugin);
        containerEl.ownerDocument = oldDocument;

        await view.onOpen();
        expect(target.notify('Move this notice', 5000)).toBe(true);
        expect(oldWindow.setTimeout).toHaveBeenCalledTimes(1);
        const originalDeadline = Date.now() + 5000;

        containerEl.ownerDocument = newDocument;
        emitWorkspaceEvent('layout-change');
        expect(oldWindow.clearTimeout).toHaveBeenCalledWith(1);
        expect(newWindow.setTimeout).toHaveBeenCalledTimes(1);
        const movedDeadline = Date.now() + (newWindow.setTimeout.mock.calls[0]?.[1] ?? 0);
        expect(Math.abs(movedDeadline - originalDeadline)).toBeLessThanOrEqual(50);

        await view.onClose();
        expect(newWindow.clearTimeout).toHaveBeenCalledWith(2);
        expect(getElementsByClass(containerEl, 'pa-chat-notification-area')).toHaveLength(0);
    });

    it('renders, updates and closes the Memory card in place', async () => {
        const { view, containerEl, plugin } = createView();
        const target = getChatNotificationTarget(plugin);
        const showTechnicalStatus = plugin.memoryStatus.showTechnicalStatus;
        showTechnicalStatus.mockImplementationOnce((displayTarget, mode) => {
            expect(mode).toBe('status');
            expect(displayTarget).toBe(target);
            if (!displayTarget) throw new Error('Memory status target was not passed');
            displayTarget.showMemory({
                title: 'Memory status',
                summary: 'Memory needs update',
                summaryTone: 'warning',
                details: [{ label: 'Indexed', value: '0 files', tone: 'warning' }],
                notes: ['Original notes are unchanged.'],
                progress: { message: 'Preparing notes 12/48', done: 12, total: 48, onCancel: jest.fn(), cancelDisabled: true },
            });
        });
        await view.onOpen();

        getButtonByClass(containerEl, 'pa-chat-more-button').click();
        getButtonByText(containerEl, 'Show Memory Status').click();
        expect(showTechnicalStatus).toHaveBeenCalledWith(target, 'status');
        expect(getElementByClass(containerEl, 'pa-chat-composer-menu').hidden).toBe(true);

        const memoryCard = getElementsByClass(containerEl, 'pa-chat-notification--memory')[0];
        expect(memoryCard.getAttribute('role')).toBe('region');
        expect(memoryCard.getAttribute('aria-label')).toBe('Memory status');
        expect(allText(memoryCard)).toContain('Memory needs update');
        expect(allText(memoryCard)).toContain('Indexed');
        expect(allText(memoryCard)).toContain('0 files');
        expect(allText(memoryCard)).toContain('Original notes are unchanged.');
        const track = getElementByClass(memoryCard, 'pa-chat-notification__progress-track');
        expect(track.getAttribute('role')).toBe('progressbar');
        expect(track.getAttribute('aria-valuemin')).toBe('0');
        expect(track.getAttribute('aria-valuemax')).toBe('48');
        expect(track.getAttribute('aria-valuenow')).toBe('12');
        expect(getElementByClass(memoryCard, 'pa-chat-notification__progress-fill')
            .style.getPropertyValue('width')).toBe('25%');
        expect(getElementByClass(memoryCard, 'pa-chat-notification__cancel').disabled).toBe(true);
        expect(getElementByClass(memoryCard, 'pa-chat-notification__progress-count').hidden).toBe(true);
        expect(getElementByClass(memoryCard, 'pa-chat-notification__progress-announcer').textContent)
            .toBe('Preparing notes');
        const memoryBody = getElementByClass(memoryCard, 'pa-chat-notification__body');
        const closeButton = getElementByClass(memoryCard, 'pa-chat-notification__close');
        memoryBody.scrollTop = 42;
        closeButton.focus();

        const updatedOnClose = jest.fn();
        const cancel = jest.fn();
        target.showMemory({
            title: 'Memory status',
            summary: 'Preparing Memory',
            details: [{ label: 'Processed', value: '24 notes' }],
            notes: [],
            progress: { message: 'Processing notes 24/48', done: 24, total: 48, onCancel: cancel },
            onClose: updatedOnClose,
        });
        expect(getElementsByClass(containerEl, 'pa-chat-notification--memory')[0]).toBe(memoryCard);
        expect(updatedOnClose).not.toHaveBeenCalled();
        expect(allText(memoryCard)).toContain('Processing notes');
        expect(getElementByClass(memoryCard, 'pa-chat-notification__progress-count').hidden).toBe(true);
        expect(getElementByClass(memoryCard, 'pa-chat-notification__progress-announcer').textContent)
            .toBe('Processing notes');
        expect(getElementByClass(memoryCard, 'pa-chat-notification__body')).toBe(memoryBody);
        expect(memoryBody.scrollTop).toBe(42);
        expect(document.activeElement).toBe(closeButton);
        target.showMemory({
            title: 'Memory status',
            summary: 'Preparing Memory',
            details: [{ label: 'Processed', value: '25 notes' }],
            notes: [],
            progress: { message: 'Processing notes 25/48', done: 25, total: 48, onCancel: cancel },
            onClose: updatedOnClose,
        });
        expect(getElementByClass(memoryCard, 'pa-chat-notification__progress-announcer').textContent)
            .toBe('Processing notes');
        expect(getElementByClass(memoryCard, 'pa-chat-notification__progress-count').hidden).toBe(true);
        getElementByClass(memoryCard, 'pa-chat-notification__cancel').click();
        expect(cancel).toHaveBeenCalledTimes(1);

        const documentLike = globalThis.document as unknown as { activeElement?: MockElement };
        const moreButton = getButtonByClass(containerEl, 'pa-chat-more-button');
        documentLike.activeElement = getElementByClass(memoryCard, 'pa-chat-notification__close');
        memoryCard.dispatchEvent('keydown', {
            key: 'Escape',
            isComposing: false,
            keyCode: 0,
            preventDefault: jest.fn(),
        });
        expect(updatedOnClose).toHaveBeenCalledTimes(1);
        expect(memoryCard.parentElement).toBeNull();
        expect(documentLike.activeElement).toBe(moreButton);

        const clearedOnClose = jest.fn();
        target.showMemory({ title: 'Memory status', summary: 'Latest result', details: [], notes: [], onClose: clearedOnClose });
        const secondCard = getElementsByClass(containerEl, 'pa-chat-notification--memory')[0];
        target.showMemory(null);
        expect(clearedOnClose).not.toHaveBeenCalled();
        expect(secondCard.parentElement).toBeNull();
    });

    it('bounds local notifications to the visible Chat panel above the input', async () => {
        const { view, containerEl, plugin } = createView({ panelWidth: 320 });
        const rect = (left: number, top: number, width: number, height: number): MockRect => ({
            left, top, right: left + width, bottom: top + height, width, height,
        });
        const target = getChatNotificationTarget(plugin);
        const originalInnerWidth = window.innerWidth;
        const originalInnerHeight = window.innerHeight;
        const documentWithViewport = globalThis.document as Document & { defaultView?: Window };
        const originalDefaultView = documentWithViewport.defaultView;
        window.innerWidth = 500;
        window.innerHeight = 768;
        documentWithViewport.defaultView = window;

        try {
            await view.onOpen();
            containerEl.clientWidth = 320;
            containerEl.clientHeight = 500;
            containerEl.boundingRect = rect(0, 0, 320, 500);
            const chatContainer = getElementByClass(containerEl, 'pa-chat-container');
            chatContainer.boundingRect = rect(0, 0, 320, 400);
            const input = getElementByClass(containerEl, 'pa-chat-input');
            input.boundingRect = rect(0, 400, 320, 100);
            expect(target.notify('Bounded notice', 5000)).toBe(true);
            const area = getElementByClass(containerEl, 'pa-chat-notification-area');
            expect(area.style.getPropertyValue('--pa-chat-notification-top')).toBe('12px');
            expect(area.style.getPropertyValue('--pa-chat-notification-right')).toBe('12px');
            expect(area.style.getPropertyValue('--pa-chat-notification-left')).toBe('12px');
            expect(area.style.getPropertyValue('--pa-chat-notification-bottom')).toBe('112px');

            containerEl.boundingRect = rect(-100, -20, 420, 520);
            chatContainer.boundingRect = rect(-100, -20, 420, 420);
            input.boundingRect = rect(-100, 400, 420, 120);
            expect(target.notify('Partly offscreen notice', 5000)).toBe(true);
            expect(area.style.getPropertyValue('--pa-chat-notification-top')).toBe('32px');
            expect(area.style.getPropertyValue('--pa-chat-notification-right')).toBe('12px');
            expect(area.style.getPropertyValue('--pa-chat-notification-left')).toBe('112px');
            expect(area.style.getPropertyValue('--pa-chat-notification-bottom')).toBe('112px');

            window.innerHeight = 350;
            expect(target.notify('Keyboard-bounded notice', 5000)).toBe(true);
            expect(area.style.getPropertyValue('--pa-chat-notification-bottom')).toBe('162px');
            area.boundingRect = rect(0, 30, 320, 0);
            expect(target.notify('Zero-height area notice', 5000)).toBe(false);
        } finally {
            documentWithViewport.defaultView = originalDefaultView;
            window.innerWidth = originalInnerWidth;
            window.innerHeight = originalInnerHeight;
        }
    });

    it('keeps hidden Memory state current without displaying timed notices', async () => {
        const { view, containerEl, plugin, emitWorkspaceEvent } = createView();
        const target = getChatNotificationTarget(plugin);
        plugin.memoryStatus.showTechnicalStatus.mockImplementationOnce(displayTarget => {
            expect(displayTarget).toBe(target);
            if (!displayTarget) throw new Error('Memory status target was not passed');
            displayTarget.showMemory({
                title: 'Memory status',
                summary: 'Preparing Memory',
                details: [{ label: 'Processed', value: '12 notes' }],
                notes: [],
                progress: { message: 'Processing notes 12/48', done: 12, total: 48, onCancel: jest.fn() },
            });
        });
        containerEl.clientHeight = 0;
        await view.onOpen();
        expect(target.notify('Hidden short notice', 3000)).toBe(false);
        expect(getVisibleChatNotifications(containerEl)).toHaveLength(0);

        containerEl.clientHeight = 80;
        emitWorkspaceEvent('active-leaf-change');
        getButtonByClass(containerEl, 'pa-chat-more-button').click();
        getButtonByText(containerEl, 'Show Memory Status').click();
        const memoryCard = getElementsByClass(containerEl, 'pa-chat-notification--memory')[0];
        expect(allText(memoryCard)).toContain('Processing notes 12/48');

        containerEl.clientHeight = 0;
        emitWorkspaceEvent('active-leaf-change');
        expect(target.notify('Hidden final notice', 3000)).toBe(false);
        target.showMemory({
            title: 'Memory status',
            summary: 'Memory ready',
            details: [{ label: 'Processed', value: '48 notes' }],
            notes: [],
        });
        containerEl.clientHeight = 80;
        emitWorkspaceEvent('active-leaf-change');
        expect(visibleChatNotificationByText(containerEl, 'Memory ready')).toHaveLength(1);
        expect(allText(memoryCard)).toContain('48 notes');
        expect(getElementByClass(memoryCard, 'pa-chat-notification__progress').hidden).toBe(true);
        expect(getElementByClass(memoryCard, 'pa-chat-notification__cancel').hidden).toBe(true);
    });

    it('invalidates the previous target when the same view reopens', async () => {
        const { view, containerEl, plugin } = createView();
        const firstTarget = getChatNotificationTarget(plugin);
        await view.onOpen();
        await view.onOpen();
        expect(plugin.createChatService).toHaveBeenCalledTimes(2);
        const secondTarget = getChatNotificationTarget(plugin, 1);
        expect(secondTarget).toBeDefined();
        expect(secondTarget).not.toBe(firstTarget);
        expect((firstTarget as { disposed?: boolean }).disposed).toBe(true);
        expect(firstTarget.notify('Old target notice', 3000)).toBe(false);
        expect(secondTarget?.notify('New target notice', 3000)).toBe(true);
        expect(visibleChatNotificationByText(containerEl, 'New target notice')).toHaveLength(1);
        expect(visibleChatNotificationByText(containerEl, 'Old target notice')).toHaveLength(0);
    });

    it.each([null, 'completed', 'prepared', 'partial', 'failed'])('shows unfinished saves only for a real pending record: %s', async (state) => {
        const { view, containerEl, plugin } = createView();
        const listReceipts = jest.fn(async () => state ? [{ state }] : []);
        Object.assign(plugin, { writingSave: { listReceipts, subscribeState: () => () => {} }, writingVersions: {} });
        await view.onOpen();
        const pending = getButtonByText(containerEl, 'Unfinished note saves');
        const more = getButtonByClass(containerEl, 'pa-chat-more-button');
        expect(pending.hidden).toBe(true);
        more.click();
        expect(getElementByClass(containerEl, 'pa-chat-composer-menu').hidden).toBe(false);
        await flushPromises();
        expect(pending.hidden).toBe(!state || state === 'completed');
        more.click();
        listReceipts.mockResolvedValue([]);
        more.click(); await flushPromises();
        expect(pending.hidden).toBe(true);
        expect(listReceipts).toHaveBeenCalledTimes(2);
    });

    it('keeps hidden menu items out of the layout', () => {
        const css = readFileSync('src/custom.pcss', 'utf8');
        expect(getCssRuleBlock(css, '.pa-chat-menu .pa-chat-menu-item[hidden]')).toContain('display: none;');
    });

    it('ignores an older unfinished-save query after closing and reopening More', async () => {
        const { view, containerEl, plugin } = createView();
        const resolve: Array<(receipts: Array<{ state: string }>) => void> = [];
        const listReceipts = jest.fn(() => new Promise<Array<{ state: string }>>(done => { resolve.push(done); }));
        Object.assign(plugin, { writingSave: { listReceipts, subscribeState: () => () => {} }, writingVersions: {} });
        await view.onOpen();
        const pending = getButtonByText(containerEl, 'Unfinished note saves');
        const more = getButtonByClass(containerEl, 'pa-chat-more-button');
        more.click(); more.click(); more.click();
        resolve[1]([]); await flushPromises();
        resolve[0]([{ state: 'partial' }]); await flushPromises();
        expect(pending.hidden).toBe(true);
        more.click(); more.click();
        await view.onClose();
        resolve[2]([{ state: 'failed' }]); await flushPromises();
        expect(pending.hidden).toBe(true);
    });

    it('keeps More usable when unfinished-save storage cannot be read', async () => {
        const { view, containerEl, plugin } = createView();
        Object.assign(plugin, { writingSave: { listReceipts: async () => { throw new Error('unavailable'); }, subscribeState: () => () => {} }, writingVersions: {} });
        await view.onOpen();
        getButtonByClass(containerEl, 'pa-chat-more-button').click(); await flushPromises();
        expect(getElementByClass(containerEl, 'pa-chat-composer-menu').hidden).toBe(false);
        expect(getButtonByText(containerEl, 'Unfinished note saves').hidden).toBe(true);
        expect(getButtonByText(containerEl, 'New Chat').disabled).toBe(false);
    });

    it('B-181 closes current Chat menus on keyboard hide without restoring focus or changing the draft', async () => {
        const { view, plugin, containerEl, emitWorkspaceEvent } = createView();
        Object.assign(plugin, { imageGenerationService: { list: async () => [], subscribe: () => () => undefined } });
        await view.onOpen();
        getTextArea(containerEl).value = 'hello';
        getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].resolve();
        await waitForTurnCompletion(view);
        expect(view.prefillImageDraft('Keep this draft', createImageTextSource())).toBe(true);
        const noteEditor = new MockElement('textarea');
        const hideAndReturn = () => {
            noteEditor.focus();
            containerEl.clientHeight = 0;
            emitWorkspaceEvent('active-leaf-change');
            containerEl.clientHeight = 80;
            emitWorkspaceEvent('active-leaf-change');
            expect(document.activeElement).toBe(noteEditor);
        };
        const menus = [
            ['pa-chat-more-button', 'pa-chat-composer-menu'],
            ['pa-chat-source-scope-button', 'pa-chat-source-scope-menu'],
            ['pa-chat-create-image-source-button', 'pa-chat-create-image-source-menu'],
            ['pa-chat-image-options-button', 'pa-chat-create-image-options-menu'],
            ['pa-chat-memory-chip', 'pa-chat-memory-menu'],
            ['message-more-button', 'pa-chat-message-menu'],
        ];
        for (const [triggerClass, menuClass] of menus) {
            const trigger = getButtonByClass(containerEl, triggerClass);
            const menu = getElementByClass(containerEl, menuClass);
            trigger.click();
            await flushPromises();
            expect(menu.hidden).toBe(false);
            hideAndReturn();
            expect(menu.hidden).toBe(true);
            expect(trigger.getAttribute('aria-expanded')).toBe('false');
            expect(getTextArea(containerEl).value).toBe('Keep this draft');
        }
        const area = getTextArea(containerEl);
        for (const [text, menuClass] of [['@Cre', 'pa-chat-action-typeahead'], ['#', 'pa-chat-skill-typeahead']]) {
            Object.assign(area, { selectionStart: text.length, selectionEnd: text.length });
            area.value = text;
            const menu = getElementByClass(containerEl, menuClass);
            expect(menu.hidden).toBe(false);
            hideAndReturn();
            expect(menu.hidden).toBe(true);
            expect(area.value).toBe(text);
        }
    });

    it.each(['hide', 'document'] as const)('B-181 invalidates a pending Memory menu opening on %s', async transition => {
        const { view, plugin, containerEl, emitWorkspaceEvent } = createView();
        await view.onOpen();
        await flushPromises();
        let finish!: (plan: MemoryMaintenancePlan) => void;
        plugin.memoryStatus.getMaintenancePlan.mockImplementationOnce(() =>
            new Promise<MemoryMaintenancePlan>(resolve => { finish = resolve; }));
        const trigger = getButtonByClass(containerEl, 'pa-chat-memory-chip');
        const menu = getElementByClass(containerEl, 'pa-chat-memory-menu');
        trigger.click();
        const noteEditor = new MockElement('textarea');
        noteEditor.focus();
        if (transition === 'hide') containerEl.clientHeight = 0;
        else containerEl.ownerDocument = withMockDomHelpers({}) as unknown as Document;
        emitWorkspaceEvent('active-leaf-change');
        containerEl.clientHeight = 80;
        emitWorkspaceEvent('active-leaf-change');
        finish({ reason: 'ready', action: 'none', notesToCheck: 0, requiresApproval: false, canAnswerNow: true });
        await flushPromises();
        expect(menu.hidden).toBe(true);
        expect(trigger.getAttribute('aria-expanded')).toBe('false');
        expect(document.activeElement).toBe(noteEditor);
        trigger.click();
        await flushPromises();
        expect(menu.hidden).toBe(false);
    });

    it('auto-closes the composer More menu after idle time and resets on activity', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        jest.useFakeTimers();
        const moreButton = getButtonByClass(containerEl, 'pa-chat-more-button');
        const composerMenu = getElementByClass(containerEl, 'pa-chat-composer-menu');

        moreButton.click();
        expect(composerMenu.hidden).toBe(false);

        jest.advanceTimersByTime(CHAT_MENU_IDLE_CLOSE_MS - 1);
        composerMenu.dispatchEvent('mousemove');
        jest.advanceTimersByTime(CHAT_MENU_IDLE_CLOSE_MS - 1);
        expect(composerMenu.hidden).toBe(false);

        jest.advanceTimersByTime(1);
        expect(composerMenu.hidden).toBe(true);
        expect(moreButton.getAttribute('aria-expanded')).toBe('false');
    });

    it('auto-closes the Memory chip menu after idle time and resets on activity', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        jest.useFakeTimers();
        const memoryChip = getButtonByClass(containerEl, 'pa-chat-memory-chip');
        const memoryMenu = getElementByClass(containerEl, 'pa-chat-memory-menu');

        memoryChip.click();
        for (let i = 0; i < 5; i += 1) {
            await Promise.resolve();
        }
        expect(memoryMenu.hidden).toBe(false);

        jest.advanceTimersByTime(CHAT_MENU_IDLE_CLOSE_MS - 1);
        memoryMenu.dispatchEvent('mousemove');
        jest.advanceTimersByTime(CHAT_MENU_IDLE_CLOSE_MS - 1);
        expect(memoryMenu.hidden).toBe(false);

        jest.advanceTimersByTime(1);
        expect(memoryMenu.hidden).toBe(true);
        expect(memoryChip.getAttribute('aria-expanded')).toBe('false');
    });

    it('auto-closes a message action menu after idle time', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'hello';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].onChunk('answer');
        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();

        jest.useFakeTimers();
        const messageMenuButton = getButtonByClass(containerEl, 'message-more-button');
        const messageMenu = getElementByClass(containerEl, 'pa-chat-message-menu');

        messageMenuButton.click();
        expect(messageMenu.hidden).toBe(false);
        expect(messageMenuButton.getAttribute('aria-expanded')).toBe('true');

        jest.advanceTimersByTime(CHAT_MENU_IDLE_CLOSE_MS);
        expect(messageMenu.hidden).toBe(true);
        expect(messageMenuButton.getAttribute('aria-expanded')).toBe('false');
    });

    it('flips message action menus below when there is not enough room above', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'hello';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].onChunk('answer');
        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();

        const assistantMessage = getElementsByClass(containerEl, 'llm-message')
            .find((el) => el.classList.contains('assistant'));
        if (!assistantMessage) throw new Error('assistant message not found');
        const actions = getElementByClass(assistantMessage, 'message-actions');
        const messageMenuButton = getButtonByClass(actions, 'message-more-button');
        const messageMenu = getElementByClass(actions, 'pa-chat-message-menu');
        getResponseDiv(view).boundingRect = {
            left: 0,
            top: 0,
            right: 320,
            bottom: 240,
            width: 320,
            height: 240,
        };
        actions.boundingRect = {
            left: 12,
            top: 6,
            right: 120,
            bottom: 40,
            width: 108,
            height: 34,
        };
        messageMenu.boundingRect = {
            left: 0,
            top: 0,
            right: 108,
            bottom: 88,
            width: 108,
            height: 88,
        };

        messageMenuButton.click();

        expect(messageMenu.hidden).toBe(false);
        expect(messageMenu.classList.contains('pa-chat-message-menu-below')).toBe(true);
    });

    it('copies live and finalized messages from the inline toolbar', async () => {
        const { view, containerEl } = createView();
        const writeText = globalThis.navigator.clipboard.writeText as jest.MockedFunction<(text: string) => Promise<void>>;
        await view.onOpen();

        getTextArea(containerEl).value = 'stream prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();

        const assistantMessage = getElementByClass(containerEl, 'assistant');
        const copyButton = getButtonByClass(assistantMessage, 'copy-message-button');
        expect(copyButton.disabled).toBe(true);
        copyButton.click();
        expect(writeText).not.toHaveBeenCalled();

        streamCalls[0].onChunk('partial **answer**');
        await flushPromises();
        await flushPromises();

        expect(copyButton.disabled).toBe(false);
        copyButton.click();
        await flushPromises();
        expect(writeText).toHaveBeenNthCalledWith(1, 'partial **answer**');

        streamCalls[0].onChunk('final **answer**');
        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();

        const userMessage = getElementsByClass(containerEl, 'llm-message')
            .find((el) => el.classList.contains('user'));
        const finalizedAssistant = getElementsByClass(containerEl, 'llm-message')
            .find((el) => el.classList.contains('assistant'));
        if (!userMessage || !finalizedAssistant) throw new Error('messages not found');

        getButtonByClass(userMessage, 'copy-message-button').click();
        getButtonByClass(finalizedAssistant, 'copy-message-button').click();
        await flushPromises();

        expect(writeText).toHaveBeenNthCalledWith(2, 'stream prompt');
        expect(writeText).toHaveBeenNthCalledWith(3, 'final **answer**');
    });

    it('renders the completed message toolbar and deletes its turn through the overflow menu', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'hello';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].onChunk('answer');
        streamCalls[0].resolve();
        await flushPromises();
        await flushPromises();

        const assistantMessage = getElementsByClass(containerEl, 'llm-message')
            .find((el) => el.classList.contains('assistant'));
        if (!assistantMessage) throw new Error('assistant message not found');
        const content = getElementByClass(assistantMessage, 'message-content');
        const actions = getElementByClass(assistantMessage, 'message-actions');
        const copyButton = getButtonByClass(actions, 'copy-message-button');
        const addButton = getButtonByClass(actions, 'add-to-editor-message-button');
        const menuButton = getButtonByClass(actions, 'message-more-button');
        const messageMenu = getElementByClass(actions, 'pa-chat-message-menu');

        expect(assistantMessage.children.indexOf(content)).toBeLessThan(assistantMessage.children.indexOf(actions));
        expect(actions.getAttribute('role')).toBe('group');
        expect(actions.getAttribute('aria-label')).toBe('Message actions');
        expect(copyButton.parentElement).toBe(actions);
        expect(copyButton.getAttribute('aria-label')).toBe('Copy message');
        expect(addButton.parentElement).toBe(actions);
        expect(addButton.getAttribute('aria-label')).toBe('Add to editor');
        expect(menuButton.parentElement).toBe(actions);
        expect(menuButton.getAttribute('aria-label')).toBe('More message actions');
        expect(menuButton.getAttribute('aria-haspopup')).toBeNull();
        expect(menuButton.hidden).toBe(false);
        expect(actions.children.indexOf(copyButton)).toBeLessThan(actions.children.indexOf(addButton));
        expect(actions.children.indexOf(addButton)).toBeLessThan(actions.children.indexOf(menuButton));
        expect(messageMenu.parentElement).toBe(actions);
        expect(messageMenu.hidden).toBe(true);
        expect(getButtonsByClass(messageMenu, 'delete-message-button')).toHaveLength(1);
        expect(getButtonsByClass(messageMenu, 'copy-message-button')).toHaveLength(0);
        expect(getButtonsByClass(messageMenu, 'add-to-editor-message-button')).toHaveLength(0);
        expect(getButtonsByClass(containerEl, 'delete-message-button')).toHaveLength(2);

        menuButton.click();
        expect(messageMenu.hidden).toBe(false);
        expect(menuButton.getAttribute('aria-expanded')).toBe('true');
        getButtonByClass(messageMenu, 'delete-message-button').click();
        await flushPromises();
        await flushPromises();

        expect(view.chatHistory).toEqual([]);
        expect(allText(containerEl)).not.toContain('hello');
        expect(allText(containerEl)).not.toContain('answer');
        expect(mockResetChatContext).toHaveBeenCalledTimes(1);
    });

    it('routes mobile message menu actions through the existing copy, editor, share and deletion callbacks', async () => {
        const before = { mobile: Platform.isMobile, desktop: Platform.isDesktop };
        Platform.isMobile = true;
        Platform.isDesktop = false;
        try {
            const { view, containerEl, editor } = createView({ withMarkdownLeaf: true });
            await view.onOpen();
            getTextArea(containerEl).value = 'mobile prompt';
            void getButtonByText(containerEl, 'Ask').click();
            await flushPromises();
            streamCalls[0].onChunk('mobile answer');
            streamCalls[0].resolve();
            await flushPromises();
            await flushPromises();
            const assistant = getElementByClass(containerEl, 'assistant');
            const menu = getElementByClass(assistant, 'pa-chat-mobile-message-menu');
            const more = getButtonByClass(assistant, 'message-more-button');
            expect(getElementByClass(assistant, 'message-actions').classList.contains('pa-chat-mobile-message-actions')).toBe(true);
            more.click();
            expect(allText(menu)).toContain('Copy message');
            expect(allText(menu)).toContain('Add to editor');
            getButtonByText(menu, 'Copy message').click();
            await flushPromises();
            expect(globalThis.navigator.clipboard.writeText).toHaveBeenCalledWith('mobile answer');
            expect(menu.hidden).toBe(true);
            more.click();
            getButtonByText(menu, 'Add to editor').click();
            expect(editor.replaceRange).toHaveBeenCalledWith('mobile answer', editor.getCursor());
            more.click();
            const shareLabel = getButtonByClass(assistant, 'share-card-message-button').getAttribute('aria-label')!;
            getButtonByText(menu, shareLabel).click();
            expect(mockShareCardModalOpen).toHaveBeenCalledTimes(1);
            more.click();
            getButtonByText(menu, 'Delete').click();
            await flushPromises();
            await flushPromises();
            expect(view.chatHistory).toEqual([]);
            await view.onClose();
        } finally { Platform.isMobile = before.mobile; Platform.isDesktop = before.desktop; }
    });

    it.each(['writing', 'retry'] as const)('keeps the conditional %s action reachable in the mobile menu', async kind => {
        const before = { mobile: Platform.isMobile, desktop: Platform.isDesktop };
        Platform.isMobile = true;
        Platform.isDesktop = false;
        const open = jest.spyOn(WritingVersionModal.prototype, 'open').mockImplementation(() => {});
        try {
            const store = new MemoryChatHistoryStore();
            const manager = new ChatHistoryManager({ store, generateId: () => `mobile-${kind}` });
            await manager.initialize();
            let conversation = await manager.startConversation('Mobile history');
            const versions = new WritingVersionService(store);
            const version = kind === 'writing' ? await versions.create({
                requestId: 'mobile-writing', messageId: 'mobile-answer',
                conversationId: conversation.id, turnIndex: 0, text: 'Historical answer', images: [],
            }) : undefined;
            conversation = await manager.recordTurn({
                conversationId: conversation.id, turnIndex: 0, conversation, userPrompt: 'Mobile history',
                entry: { kind: 'history', user: { role: 'user', content: 'Mobile history' },
                    assistant: { role: 'assistant', content: 'Historical answer',
                        ...(version ? { writingVersionId: version.id }
                            : { agentExecution: { runId: 'mobile-interrupted', state: 'running' as const } }),
                    } },
            });
            await manager.setActiveConversationId(conversation.id);
            const { view, plugin, containerEl } = createView({ chatHistoryManager: manager });
            Object.assign(plugin, { writingVersions: versions });
            await view.onOpen();
            const sourceClass = kind === 'writing' ? 'pa-chat-writing-action' : 'retry-message-button';
            for (let index = 0; index < 12 && !getElementsByClass(containerEl, sourceClass).length; index++) await flushPromises();
            const assistant = getElementByClass(containerEl, 'assistant');
            const source = getButtonByClass(assistant, sourceClass);
            getButtonByClass(assistant, 'message-more-button').click();
            const menu = getElementByClass(assistant, 'pa-chat-mobile-message-menu');
            getButtonByText(menu, source.getAttribute('aria-label')!).click();
            expect(menu.hidden).toBe(true);
            if (kind === 'writing') expect(open).toHaveBeenCalledTimes(1);
            else {
                await waitForStreamCallCount(streamCalls, 1);
                expect(streamCalls[0].prompt).toContain('Original goal: Mobile history');
                streamCalls[0].resolve();
                await waitForTurnCompletion(view);
            }
            await view.onClose();
        } finally {
            open.mockRestore();
            Platform.isMobile = before.mobile;
            Platform.isDesktop = before.desktop;
        }
    });

    it('updates a mobile menu copy action when streamed text becomes available', async () => {
        const before = { mobile: Platform.isMobile, desktop: Platform.isDesktop };
        Platform.isMobile = true;
        Platform.isDesktop = false;
        try {
            const { view, containerEl } = createView();
            await view.onOpen();
            getTextArea(containerEl).value = 'mobile streaming';
            void getButtonByText(containerEl, 'Ask').click();
            await flushPromises();
            const assistant = getElementByClass(containerEl, 'assistant');
            getButtonByClass(assistant, 'message-more-button').click();
            const menu = getElementByClass(assistant, 'pa-chat-mobile-message-menu');
            const copy = getButtonByText(menu, 'Copy message');
            expect(copy.disabled).toBe(true);
            streamCalls[0].onChunk('partial mobile answer');
            await flushPromises();
            expect(copy.disabled).toBe(false);
            copy.click();
            await flushPromises();
            expect(globalThis.navigator.clipboard.writeText).toHaveBeenCalledWith('partial mobile answer');
            streamCalls[0].resolve();
            await flushPromises();
            await view.onClose();
        } finally { Platform.isMobile = before.mobile; Platform.isDesktop = before.desktop; }
    });

    it('keeps the Memory chip menu and More menu mutually exclusive', async () => {
        let resolvePlan: (plan: MemoryMaintenancePlan) => void = () => {};
        const pendingPlan = new Promise<MemoryMaintenancePlan>((resolve) => {
            resolvePlan = resolve;
        });
        const { view, containerEl, plugin } = createView();
        plugin.memoryStatus.getMaintenancePlan.mockReturnValue(pendingPlan);
        await view.onOpen();

        const memoryChip = getButtonByClass(containerEl, 'pa-chat-memory-chip');
        const memoryMenu = getElementByClass(containerEl, 'pa-chat-memory-menu');
        const moreButton = getButtonByClass(containerEl, 'pa-chat-more-button');
        const composerMenu = getElementByClass(containerEl, 'pa-chat-composer-menu');

        memoryChip.click();
        moreButton.click();
        expect(composerMenu.hidden).toBe(false);
        expect(moreButton.getAttribute('aria-expanded')).toBe('true');
        expect(memoryMenu.hidden).toBe(true);
        expect(memoryChip.getAttribute('aria-expanded')).toBe('false');

        resolvePlan({
            reason: 'ready',
            action: 'none',
            notesToCheck: 0,
            requiresApproval: false,
            canAnswerNow: true,
        });
        await flushPromises();

        expect(memoryMenu.hidden).toBe(true);
        expect(memoryChip.getAttribute('aria-expanded')).toBe('false');
    });

    it('opens the Memory chip menu with product state and update action', async () => {
        const { view, containerEl, plugin } = createView();
        const target = getChatNotificationTarget(plugin);
        plugin.memoryStatus.getMaintenancePlan.mockResolvedValue({
            reason: 'changed-notes',
            action: 'refresh',
            notesToCheck: 4,
            notesLikelyToUpdate: 2,
            requiresApproval: true,
            canAnswerNow: true,
        });
        await view.onOpen();
        await flushPromises();

        const memoryChip = getButtonByClass(containerEl, 'pa-chat-memory-chip');
        memoryChip.click();
        await flushPromises();

        const memoryMenu = getElementByClass(containerEl, 'pa-chat-memory-menu');
        expect(memoryMenu.hidden).toBe(false);
        expect(memoryChip.getAttribute('aria-expanded')).toBe('true');
        expect(allText(memoryMenu)).toContain('Memory needs update');
        getButtonByText(memoryMenu, 'Update memory').click();
        await flushPromises();

        expect(plugin.memoryStatus.updateFromCommand).toHaveBeenCalledTimes(1);
        expect(plugin.memoryStatus.updateFromCommand).toHaveBeenCalledWith(target);
    });

    it('keeps Memory state and update reachable through More in a compact sidebar', async () => {
        const { view, containerEl, plugin } = createView({ panelWidth: 340 });
        const target = getChatNotificationTarget(plugin);
        plugin.memoryStatus.getMaintenancePlan.mockResolvedValue({
            reason: 'changed-notes',
            action: 'refresh',
            notesToCheck: 4,
            notesLikelyToUpdate: 2,
            requiresApproval: true,
            canAnswerNow: true,
        });
        await view.onOpen();
        await flushPromises();

        const moreButton = getButtonByClass(containerEl, 'pa-chat-more-button');
        moreButton.click();
        const moreMenu = getElementByClass(containerEl, 'pa-chat-composer-menu');
        const compactMemoryButton = getButtonByClass(moreMenu, 'pa-chat-compact-memory-action');
        expect(allText(compactMemoryButton)).toContain('Memory needs update');
        compactMemoryButton.click();
        await flushPromises();

        const memoryMenu = getElementByClass(containerEl, 'pa-chat-memory-menu');
        expect(moreMenu.hidden).toBe(true);
        expect(memoryMenu.parentElement).toBe(getElementByClass(containerEl, 'pa-chat-more-control'));
        expect(memoryMenu.hidden).toBe(false);
        expect(memoryMenu.classList.contains('pa-chat-compact-memory-menu')).toBe(true);
        expect(allText(memoryMenu)).toContain('Memory needs update');
        getButtonByText(memoryMenu, 'Update memory').click();
        await flushPromises();
        expect(plugin.memoryStatus.updateFromCommand).toHaveBeenCalledTimes(1);
        expect(plugin.memoryStatus.updateFromCommand).toHaveBeenCalledWith(target);
        expect(memoryMenu.hidden).toBe(true);
    });

    it.each([false, true])('keeps lexical preparation actionable and refreshes its result (completed: %s)', async (completed) => {
        const { view, containerEl, plugin } = createView();
        const target = getChatNotificationTarget(plugin);
        plugin.memoryStatus.getMaintenancePlan.mockResolvedValue({
            reason: 'lexical-profile-stale',
            action: 'rebuild-lexical',
            notesToCheck: 1852,
            requiresApproval: true,
            canAnswerNow: true,
        });
        plugin.memoryStatus.prepareFromCommand.mockImplementation(async () => {
            if (completed) {
                plugin.memoryStatus.getMaintenancePlan.mockResolvedValue({
                    reason: 'ready',
                    action: 'none',
                    notesToCheck: 1852,
                    requiresApproval: false,
                    canAnswerNow: true,
                });
            }
        });
        await view.onOpen();
        await flushPromises();

        const memoryChip = getButtonByClass(containerEl, 'pa-chat-memory-chip');
        expect(memoryChip.getAttribute('aria-label')).toBe('Memory needs update');
        expect(memoryChip.classList.contains('personal-assistant-ai-statusbar-needs-update')).toBe(true);
        memoryChip.click();
        await flushPromises();

        const memoryMenu = getElementByClass(containerEl, 'pa-chat-memory-menu');
        expect(allText(memoryMenu)).not.toContain('Memory unavailable');
        getButtonByText(memoryMenu, 'Update Memory search').click();
        await flushPromises();

        expect(plugin.memoryStatus.prepareFromCommand).toHaveBeenCalledTimes(1);
        expect(plugin.memoryStatus.prepareFromCommand).toHaveBeenCalledWith(target);
        expect(plugin.memoryStatus.updateFromCommand).not.toHaveBeenCalled();
        expect(memoryMenu.hidden).toBe(true);
        expect(memoryChip.getAttribute('aria-label')).toBe(completed ? 'Memory ready' : 'Memory needs update');

        memoryChip.click();
        await flushPromises();
        expect(allText(memoryMenu).includes('Update Memory search')).toBe(!completed);
    });

    it('refreshes the Memory chip while open and unsubscribes Memory and settings listeners on close', async () => {
        const { view, containerEl, plugin, emitMemoryStatusChanged, getMemoryStatusListenerCount,
            getSettingsChangeListenerCount } = createView();
        plugin.memoryStatus.getMaintenancePlan
            .mockResolvedValueOnce({
                reason: 'changed-notes',
                action: 'refresh',
                notesToCheck: 4,
                notesLikelyToUpdate: 2,
                requiresApproval: true,
                canAnswerNow: true,
            })
            .mockResolvedValue({
                reason: 'ready',
                action: 'none',
                notesToCheck: 4,
                requiresApproval: false,
                canAnswerNow: true,
            });

        await view.onOpen();
        expect(getMemoryStatusListenerCount()).toBe(1);
        expect(getSettingsChangeListenerCount()).toBe(1);
        await flushPromises();

        const memoryChip = getButtonByClass(containerEl, 'pa-chat-memory-chip');
        expect(memoryChip.classList.contains('personal-assistant-ai-statusbar-needs-update')).toBe(true);
        expect(memoryChip.getAttribute('aria-label')).toBe('Memory needs update');

        await emitMemoryStatusChanged();
        await flushPromises();

        expect(memoryChip.classList.contains('personal-assistant-ai-statusbar-needs-update')).toBe(false);
        expect(memoryChip.classList.contains('personal-assistant-ai-statusbar-ready')).toBe(true);
        expect(memoryChip.getAttribute('aria-label')).toBe('Memory ready');

        await view.onClose();
        expect(getMemoryStatusListenerCount()).toBe(0);
        expect(getSettingsChangeListenerCount()).toBe(0);
    });

    it('gives active preparation precedence over a delayed resolved Memory plan', async () => {
        let resolvePlan: (plan: MemoryMaintenancePlan) => void = () => undefined;
        const { view, containerEl, plugin, emitMemoryStatusChanged } = createView();
        plugin.memoryStatus.getMaintenancePlan.mockReturnValue(new Promise<MemoryMaintenancePlan>((resolve) => {
            resolvePlan = resolve;
        }));
        let snapshot: MemoryStatusSnapshot = {
            enabled: true,
            status: 'unknown',
            dirtyCount: 0,
            verificationPending: 0,
        };
        plugin.memoryStatus.getStatusSnapshot.mockImplementation(() => ({ ...snapshot }));
        await view.onOpen();
        await flushPromises();

        expect(plugin.memoryStatus.getMaintenancePlan).toHaveBeenCalledTimes(1);
        snapshot = {
            enabled: true,
            status: 'preparing',
            dirtyCount: 0,
            verificationPending: 0,
            preparation: {
                action: 'rebuild',
                message: 'Processing notes 2/3',
                phase: 'writing',
                filesDone: 2,
                filesTotal: 3,
                startedAt: 1,
            },
        };
        await emitMemoryStatusChanged();
        await flushPromises();
        snapshot = {
            enabled: true,
            status: 'ready',
            dirtyCount: 0,
            verificationPending: 0,
        };
        plugin.memoryStatus.getMaintenancePlan.mockResolvedValue({
            reason: 'ready',
            action: 'none',
            notesToCheck: 0,
            requiresApproval: false,
            canAnswerNow: true,
        });
        await emitMemoryStatusChanged();
        await flushPromises();

        const memoryChip = getButtonByClass(containerEl, 'pa-chat-memory-chip');
        expect(memoryChip.getAttribute('aria-label')).toBe('Memory ready');

        resolvePlan({
            reason: 'unavailable',
            action: 'none',
            notesToCheck: 0,
            requiresApproval: false,
            canAnswerNow: true,
        });
        await flushPromises();

        expect(memoryChip.getAttribute('aria-label')).toBe('Memory ready');
        expect(memoryChip.classList.contains('personal-assistant-ai-statusbar-ready')).toBe(true);
    });

    it('gives active preparation precedence over a delayed rejected plan and keeps viewing explicit', async () => {
        let rejectPlan: (reason: unknown) => void = () => undefined;
        const { view, containerEl, plugin } = createView();
        plugin.memoryStatus.getMaintenancePlan.mockReturnValue(new Promise<MemoryMaintenancePlan>((_resolve, reject) => {
            rejectPlan = reject;
        }));
        let snapshot: MemoryStatusSnapshot = {
            enabled: true,
            status: 'unknown',
            dirtyCount: 0,
            verificationPending: 0,
        };
        plugin.memoryStatus.getStatusSnapshot.mockImplementation(() => ({ ...snapshot }));

        await view.onOpen();
        await flushPromises();
        expect(plugin.memoryStatus.getMaintenancePlan).toHaveBeenCalledTimes(1);
        snapshot = {
            enabled: true,
            status: 'preparing',
            dirtyCount: 0,
            verificationPending: 0,
            preparation: {
                action: 'rebuild',
                message: 'Processing notes 2/3',
                phase: 'writing',
                filesDone: 2,
                filesTotal: 3,
                startedAt: 1,
            },
        };
        rejectPlan(new Error('configuration changed'));
        await flushPromises();

        const memoryChip = getButtonByClass(containerEl, 'pa-chat-memory-chip');
        expect(memoryChip.getAttribute('aria-label')).toBe('Memory preparing');
        expect(plugin.memoryStatus.showPreparationProgress).not.toHaveBeenCalled();

        memoryChip.click();
        await flushPromises();
        const memoryMenu = getElementByClass(containerEl, 'pa-chat-memory-menu');
        expect(allText(memoryMenu)).toContain('View progress');
        expect(allText(memoryMenu)).toContain('Show Memory Status');
        getButtonByText(memoryMenu, 'View progress').click();
        expect(plugin.memoryStatus.showTechnicalStatus).toHaveBeenCalledTimes(1);
        expect(plugin.memoryStatus.showTechnicalStatus).toHaveBeenCalledWith(getChatNotificationTarget(plugin), 'progress');
        expect(plugin.memoryStatus.showPreparationProgress).not.toHaveBeenCalled();
    });

    it('keeps Memory diagnostics and settings behind menu entries', async () => {
        const { view, containerEl, plugin, app } = createView();
        await view.onOpen();
        await flushPromises();

        getButtonByClass(containerEl, 'pa-chat-memory-chip').click();
        await flushPromises();
        let memoryMenu = getElementByClass(containerEl, 'pa-chat-memory-menu');
        getButtonByText(memoryMenu, 'Open settings').click();
        expect(plugin.openMemorySettings).toHaveBeenCalledWith();
        expect(app.setting.open).not.toHaveBeenCalled();
        expect(app.setting.openTabById).not.toHaveBeenCalled();

        getButtonByClass(containerEl, 'pa-chat-memory-chip').click();
        await flushPromises();
        memoryMenu = getElementByClass(containerEl, 'pa-chat-memory-menu');
        getButtonByText(memoryMenu, 'Show Memory Status').click();
        expect(plugin.memoryStatus.showTechnicalStatus).toHaveBeenCalledTimes(1);
    });

    it('falls back to the plugin root settings when the Memory settings entry is unavailable', async () => {
        const { view, containerEl, plugin, app } = createView();
        delete (plugin as { openMemorySettings?: () => void }).openMemorySettings;
        await view.onOpen();
        await flushPromises();

        getButtonByClass(containerEl, 'pa-chat-memory-chip').click();
        await flushPromises();
        const memoryMenu = getElementByClass(containerEl, 'pa-chat-memory-menu');
        getButtonByText(memoryMenu, 'Open settings').click();

        expect(app.setting.open).toHaveBeenCalledTimes(1);
        expect(app.setting.openTabById).toHaveBeenCalledWith('personal-assistant');
    });

    it('adds a polite live region and keyboard toggle to the activity row', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'status prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].options.onStatus?.({ type: 'thinking' } as ChatAgentStatus);

        const summary = getElementByClass(containerEl, 'thinking-status-summary');
        const header = getElementByClass(containerEl, 'thinking-status-header');
        const toggle = getButtonByClass(containerEl, 'thinking-status-toggle');
        const details = getElementByClass(containerEl, 'thinking-status-details');
        expect(summary.getAttribute('aria-live')).toBe('polite');
        expect(header.getAttribute('role')).toBeNull();
        expect(header.getAttribute('tabindex')).toBeNull();
        expect(toggle.getAttribute('aria-controls')).toBe(details.id);
        expect(toggle.getAttribute('aria-expanded')).toBe('false');

        toggle.click();

        expect(details.hidden).toBe(false);
        expect(toggle.getAttribute('aria-expanded')).toBe('true');
    });

    it('coalesces repeated activity details without dropping distinct live steps', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'status prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].options.onStatus?.({ type: 'thinking' } as ChatAgentStatus);
        streamCalls[0].options.onStatus?.({ type: 'thinking' } as ChatAgentStatus);
        for (let index = 1; index <= 8; index += 1) {
            streamCalls[0].options.onStatus?.({
                type: 'memory-prefetching',
                query: `step ${index}`,
            } as ChatAgentStatus);
        }

        const details = getElementsByClass(containerEl, 'thinking-status-detail-item');
        expect(details).toHaveLength(10);
        expect(allText(containerEl)).toContain('Preparing this request');
        expect(allText(containerEl)).toContain('Searching notes: step 8');
    });

    it('uses product language for Memory activity statuses', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'memory status prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].options.onStatus?.({ type: 'memory-reranking', candidateCount: 2 });
        streamCalls[0].options.onStatus?.({
            type: 'memory-expanded',
            sources: [{ path: 'folder/project.md' }],
            anchoredCount: 1,
            indexedFallbackCount: 1,
        });
        streamCalls[0].options.onStatus?.({ type: 'memory-skipped', reason: 'Memory search returned 0 source(s).' });
        streamCalls[0].options.onStatus?.({
            type: 'tool-running',
            tool: 'read_note_outline',
            message: 'Reading outline for 0.unsorted/Dog.md',
        });
        streamCalls[0].options.onStatus?.({ type: 'tool-skipped', tool: 'read_note_outline', reason: 'technical tool failure' });

        expect(allText(containerEl)).toContain('No related notes found');
        expect(allText(containerEl)).toContain('Checking 2 related notes...');
        expect(allText(containerEl)).toContain('Reading selected notes...');
        expect(allText(containerEl)).toContain('Context unavailable');
        expect(allText(containerEl)).toContain('Reading note outline...');
        expect(allText(containerEl)).toContain('Context Used');
        expect(allText(containerEl)).not.toContain('fallback path');
        expect(allText(containerEl)).not.toContain('memory references');
        expect(allText(containerEl)).not.toContain('candidate');
        expect(allText(containerEl)).not.toContain('indexed fallback');
        expect(allText(containerEl)).not.toContain('Fallback');
        expect(allText(containerEl)).not.toContain('Read-only tool');
        expect(allText(containerEl)).not.toContain('0.unsorted/Dog.md');
    });

    it.each(['current-status', 'final-history', 'late-close', 'sdk-child', 'unbound-sdk-child', 'sdk-no-text-cancel',
        'direct-later-turn', 'sdk-later-turn', 'wrong-active-turn'] as const)(
        'retains a same-request native Operations completion in %s', async assertion => {
            const store = new MemoryChatHistoryStore();
            const manager = new ChatHistoryManager({ store, generateId: () => 'current-operations-conversation' });
            const { view, plugin, containerEl } = createView({ chatHistoryManager: manager, operationsEnabled: true });
            const file = { path: 'notes/change.md', extension: 'md' };
            let body = 'Blue kite';
            const vault = {
                getAbstractFileByPath: (path: string) => path === file.path ? file : null,
                adapter: { exists: async (path: string) => path === file.path },
                read: async () => body,
                create: jest.fn(async () => file),
                process: jest.fn(async (_file: unknown, transform: (text: string) => string) => { body = transform(body); }),
            };
            const operations = new OperationsService({ vault, trashFile: async () => {}, isOperationsAgentEnabled: () => true });
            const session = operations.createSession({ surface: 'chat' });
            const service = new RealChatService(createAiServiceHost(), session);
            Object.assign(plugin.createChatService.mock.results[0].value as object, {
                registerOperationsContextPersistence: service.registerOperationsContextPersistence.bind(service),
                refreshOperationsActionState: service.refreshOperationsActionState.bind(service),
                getVisibleOperationsStatus: service.getVisibleOperationsStatus.bind(service),
                subscribeOperations: service.subscribeOperations.bind(service),
                dispose: service.dispose.bind(service),
            });
            try {
                await view.onOpen();
                getTextArea(containerEl).value = 'Change Blue to Green now.';
                void getButtonByText(containerEl, 'Ask').click();
                await flushPromises();
                const call = streamCalls[0];
                emitCanonical(call, canonicalEvent({ type: 'agent_start', scope: 'run', turnId: '__run__' }));
                emitCanonical(call, canonicalEvent({ type: 'turn_start' }));
                const guard = { isCurrent: () => true, isPathAllowed: () => true, isNoteDomainAllowed: () => true };
                const laterTurn = assertion === 'direct-later-turn' || assertion === 'sdk-later-turn' || assertion === 'wrong-active-turn';
                const stageTurnId = laterTurn ? 'stage-turn' : 'turn_1';
                if (laterTurn) {
                    emitCanonical(call, canonicalEvent({ type: 'message_end', message: assistantMessage('read-assistant', [
                        { type: 'toolCall', id: 'read-first', name: 'read_note', input: { path: file.path } },
                    ]) }));
                    emitCanonical(call, canonicalEvent({ type: 'message_end', message: toolResultMessage('read-first-result', {
                        toolCallId: 'read-first', toolName: 'read_note', content: { promptText: await vault.read(), includeInNextPrompt: true },
                    }) }));
                    emitCanonical(call, canonicalEvent({ type: 'turn_end', status: 'completed' }));
                    emitCanonical(call, canonicalEvent({ type: 'turn_start', turnId: stageTurnId }));
                }
                const sdkChild = assertion === 'sdk-child' || assertion === 'unbound-sdk-child' || assertion === 'sdk-no-text-cancel'
                    || assertion === 'sdk-later-turn';
                const lineage = completeInputLineage([{ kind: 'user-text', messageId: 'current-operations-user' }]);
                const childLineage = completeInputLineage([...lineage.dependencies,
                    { kind: 'vault', path: 'notes/sdk-source.txt', via: 'note', resourceRef: 'sdk-source-ref' }]);
                const childCallId = sdkChild ? 'sdk-child-call' : 'stage-call';
                const intent = await session.stage({ runId: 'run_ui_1', turnId: assertion === 'wrong-active-turn' ? 'turn_1' : stageTurnId,
                    mode: 'apply', taskSourceReadGuard: guard,
                    ...(sdkChild ? { hostParentBinding: { parentToolCallId: 'parent-code-call',
                        parentAssistantId: assertion === 'unbound-sdk-child' ? 'foreign-assistant' : 'stage-assistant' },
                    inputLineage: childLineage } : {}),
                    operations: [{ toolCallId: childCallId, name: 'vault_process', input: {
                        path: file.path, operation: 'replace', params: { search: 'Blue', replace: 'Green', occurrence: 'first' },
                    } }] });
                emitCanonical(call, canonicalEvent({ type: 'message_end', turnId: stageTurnId, message: {
                    ...assistantMessage('stage-assistant', [{ type: 'toolCall',
                        id: sdkChild ? 'parent-code-call' : 'stage-call',
                        name: sdkChild ? 'execute_obsidian_code' : 'vault_process', input: {} }]),
                    inputLineage: lineage,
                } }));
                emitCanonical(call, canonicalEvent({ type: 'agent_start', scope: 'run', turnId: '__run__', runId: intent.runId }));
        call.options.onOperationsIntentStaged?.(intent);
                let releaseNative: (() => void) | undefined;
                let nativeStarted: Promise<void> | undefined;
                if (assertion === 'late-close') {
                    nativeStarted = new Promise<void>(started => {
                        vault.process.mockImplementationOnce(async (_file, transform) => {
                            const next = transform(body);
                            started();
                            await new Promise<void>(resolve => { releaseNative = resolve; });
                            body = next;
                        });
                    });
                }
                const execution = service.executeOperationsIntentFromAgent({ intentId: intent.id,
                    runId: intent.runId, taskSourceReadGuard: guard, signal: call.signal });
                let closedText: string | undefined;
                if (nativeStarted) {
                    await nativeStarted;
                    await view.onClose();
                    closedText = allText(containerEl);
                    releaseNative!();
                }
                if (assertion === 'unbound-sdk-child' || assertion === 'wrong-active-turn') {
                    await expect(execution).rejects.toThrow('The original Operations request could not be saved; execution did not start.');
                    expect(body).toBe('Blue kite');
                    expect(vault.process).not.toHaveBeenCalled();
                    call.resolve();
                    await flushPromises();
                    return;
                }
                const completed = await execution;
                expect(completed.state).toBe('completed');
                expect(body).toBe('Green kite');
                expect(vault.process).toHaveBeenCalledTimes(1);
                if (laterTurn) {
                    const savedRunning = await manager.getTurns(call.options.operationsStatus!.conversationId);
                    expect(savedRunning[0].assistant.actionStates).toEqual([expect.objectContaining({
                        operationId: intent.id, phase: 'completed',
                        receipt: { kind: 'operations-result', intentId: intent.id, state: 'completed' },
                        origin: expect.objectContaining({ assistantId: 'stage-assistant', callId: childCallId }),
                    })]);
                }
                if (assertion === 'sdk-no-text-cancel') {
                    const conversationId = call.options.operationsStatus!.conversationId;
                    const receiptId = completed.operations[0].receiptId!;
                    const originalFact = { owner: 'operations', operationId: intent.id, phase: 'completed',
                        receipt: { kind: 'operations-result', intentId: intent.id, state: 'completed' },
                        actions: [expect.objectContaining({ receiptId, phase: 'applied' })] };
                    expect((await manager.getTurns(conversationId))[0].assistant.actionStates)
                        .toEqual([expect.objectContaining(originalFact)]);
                    getButtonByClass(containerEl, 'cancel-button').click();
                    expect(call.signal?.aborted).toBe(true);
                    call.reject(new DOMException('Aborted', 'AbortError'));
                    await waitForTurnCompletion(view);
                    const saved = await manager.getTurns(conversationId);
                    expect(saved).toHaveLength(1);
                    expect(saved[0].assistant.actionStates).toEqual([expect.objectContaining(originalFact)]);
                    expect(saved[0].assistant.turnStatus).toBe('aborted');
                    expect(view.chatHistory[1].canonicalTurn?.status).toBe('aborted');
                    expect(view.chatHistory[1].canonicalTurn?.actionStates).toEqual([expect.objectContaining(originalFact)]);
                    expect(view.chatHistory[1].content).toBe('Generation cancelled');
                    expect(body).toBe('Green kite'); expect(vault.process).toHaveBeenCalledTimes(1);
                    getTextArea(containerEl).value = 'Refresh the original operation after Stop.';
                    void getButtonByText(containerEl, 'Ask').click();
                    await waitForStreamCallCount(streamCalls, 2);
                    const nextHistory = streamCalls[1].chatHistory as ChatMessage[];
                    const nextAssistant = nextHistory.find(message => message.role === 'assistant'
                        && message.canonicalTurn?.actionStates?.some(state => state.operationId === intent.id));
                    expect(nextAssistant?.canonicalTurn?.actionStates).toEqual([expect.objectContaining(originalFact)]);
                    expect(projectActionStates(additionalHistoricalActionStates(nextAssistant!)))
                        .toEqual([expect.objectContaining({ owner: 'operations', operationId: intent.id, phase: 'completed',
                            actions: [expect.objectContaining({ receiptId, phase: 'applied' })] })]);
                    streamCalls[1].resolve(); await waitForTurnCompletion(view);
                    return;
                }
                if (assertion === 'current-status') {
                    const status = call.options.operationsStatus!;
                    expect(await status.read({ intentId: intent.id })).toMatchObject({ available: true, state: 'completed', undoAvailable: true });
                    const foreign = await session.stage({ runId: 'foreign-run', turnId: 'foreign-turn', operations: [
                        { toolCallId: 'foreign-call', name: 'vault_append', input: { path: file.path, content: 'Unrelated' } },
                    ] });
                    expect(service.getVisibleOperationsStatus(foreign.id, foreign.runId).available).toBe(true);
                    expect(await status.read({ intentId: foreign.id })).toEqual({ intentId: foreign.id, available: false, reason: 'not_visible' });
                }
                if (assertion === 'late-close') {
                    expect(completed.operations[0].undoAvailable).toBe(false);
                    expect(await call.options.operationsStatus!.read({ intentId: intent.id })).toEqual({
                        intentId: intent.id, available: false, reason: 'not_visible',
                    });
                    call.resolve();
                    for (let index = 0; index < 8; index++) await flushPromises();
                    const saved = await manager.getTurns(call.options.operationsStatus!.conversationId);
                    expect(saved[0].assistant.actionStates).toEqual([expect.objectContaining({
                        owner: 'operations', operationId: intent.id, phase: 'completed', operationsUndoAvailable: false,
                        origin: expect.objectContaining({ runId: intent.runId }), inputLineage: lineage,
                    })]);
                    expect(allText(containerEl)).toBe(closedText);
                    return;
                }
                emitCanonical(call, canonicalEvent({ type: 'turn_end', turnId: 'execute-turn', status: 'completed' }));
                emitCanonical(call, canonicalEvent({ type: 'turn_start', turnId: 'final-turn' }));
                emitCanonical(call, canonicalEvent({ type: 'message_end', turnId: 'final-turn', message: {
                    ...assistantMessage('final-assistant', [{ type: 'text', text: 'Updated the note.' }]), inputLineage: lineage,
                } }));
                emitCanonical(call, canonicalEvent({ type: 'turn_end', turnId: 'final-turn', status: 'completed' }));
                emitCanonical(call, canonicalEvent({ type: 'agent_end', scope: 'run', turnId: '__run__', status: 'completed' }));
                call.resolve();
                for (let index = 0; index < 8; index++) await flushPromises();
                if (assertion === 'final-history' || assertion === 'sdk-child') {
                    const saved = await manager.getTurns(call.options.operationsStatus!.conversationId);
                    expect(saved).toHaveLength(1);
                    expect(saved[0].assistant.actionStates).toEqual([expect.objectContaining({
                        owner: 'operations', operationId: intent.id, phase: 'completed',
                        receipt: { kind: 'operations-result', intentId: intent.id, state: 'completed' },
                        operationsUndoAvailable: true,
                        ...(assertion === 'sdk-child' ? { origin: expect.objectContaining({
                            assistantId: 'stage-assistant', callId: childCallId }), inputLineage: childLineage } : {}),
                    })]);
                    expect(view.chatHistory[1].canonicalTurn?.actionStates?.[0].phase).toBe('completed');
                }
            } finally { service.dispose(); operations.dispose(); }
        },
    );

    it('renders one request Operations card per user run and keeps preview separate', async () => {
        const { view, plugin, containerEl } = createView({ operationsEnabled: true });
        const file = { path: 'notes/change.md', extension: 'md' };
        let body = 'Blue kite';
        const vault = {
            getAbstractFileByPath: (path: string) => path === file.path ? file : null,
            adapter: { exists: async (path: string) => path === file.path },
            read: async () => body,
            create: jest.fn(async () => file),
            process: jest.fn(async (_file: unknown, transform: (text: string) => string) => { body = transform(body); }),
        };
        const operations = new OperationsService({ vault, trashFile: async () => {}, isOperationsAgentEnabled: () => true });
        const session = operations.createSession({ surface: 'chat' });
        const service = new RealChatService(createAiServiceHost(), session);
        Object.assign(plugin.createChatService.mock.results[0].value as object, {
            subscribeOperations: service.subscribeOperations.bind(service),
            undoOperationsRequest: session.undoRequest.bind(session),
            dispose: service.dispose.bind(service),
        });
        try {
            await view.onOpen();
            const runPrompt = async (prompt: string) => {
                getTextArea(containerEl).value = prompt;
                void getButtonByText(containerEl, 'Ask').click();
                await waitForStreamCallCount(streamCalls, streamCalls.length + 1);
                return streamCalls[streamCalls.length - 1];
            };
            const call = await runPrompt('Change the note across steps.');
            emitCanonical(call, canonicalEvent({ type: 'agent_start', scope: 'run', turnId: '__run__' }));
            emitCanonical(call, canonicalEvent({ type: 'turn_start' }));
            const guard = { isCurrent: () => true, isPathAllowed: () => true, isNoteDomainAllowed: () => true };
            const lineage = completeInputLineage([{ kind: 'user-text', messageId: 'request-card-user' }]);
            const emitStageAssistant = (turnId: string, id: string, name: string) => emitCanonical(call, canonicalEvent({
                type: 'message_end', turnId, message: {
                    ...assistantMessage(`${id}-assistant`, [{ type: 'toolCall', id: `${id}-call`, name, input: {} }]),
                    inputLineage: lineage,
                } }));
            const admit = async (intent: OperationsIntent) => {
                emitStageAssistant(intent.turnId, intent.id, intent.operations[0].name);
                emitCanonical(call, canonicalEvent({ type: 'agent_start', scope: 'run', turnId: '__run__', runId: intent.runId }));
        call.options.onOperationsIntentStaged?.(intent);
            };
            const foreign = await session.stage({ runId: 'stale_run', turnId: 'stale_turn', taskSourceReadGuard: guard,
                operations: [{ toolCallId: 'stale-call', name: 'vault_process', input: {
                    path: file.path, operation: 'replace', params: { search: 'Blue', replace: 'Stale', occurrence: 'first' } } }] });
            const registerPersistence = jest.spyOn(service, 'registerOperationsContextPersistence');
            call.options.onOperationsIntentStaged?.(foreign);
            expect(getElementsByClass(containerEl, 'pa-operations-request-card')).toHaveLength(0);
            expect(registerPersistence).not.toHaveBeenCalled();
            const first = await session.stage({ runId: 'run_ui_1', turnId: 'turn_1', taskSourceReadGuard: guard,
                operations: [{ toolCallId: 'first-call', name: 'vault_process', input: {
                    path: file.path, operation: 'replace', params: { search: 'Blue', replace: 'Aqua', occurrence: 'first' } } }] });
            await admit(first);
            const firstResult = await service.executeOperationsIntentFromAgent({ intentId: first.id,
                runId: first.runId, taskSourceReadGuard: guard, signal: call.signal });
            expect(firstResult.state).toBe('completed');
            expect(body).toBe('Aqua kite');
            // The second batch is prepared from the real first result.
            const second = await session.stage({ runId: 'run_ui_1', turnId: 'turn_2', taskSourceReadGuard: guard,
                operations: [{ toolCallId: 'second-call', name: 'vault_process', input: {
                    path: file.path, operation: 'replace', params: { search: 'Aqua', replace: 'Green', occurrence: 'first' } } }] });
            await admit(second);
            const secondResult = await service.executeOperationsIntentFromAgent({ intentId: second.id,
                runId: second.runId, taskSourceReadGuard: guard, signal: call.signal });
            expect(secondResult.state).toBe('completed');
            expect(body).toBe('Green kite');
            // A duplicate staged event reuses the same identity.
            await admit(second);
            const preview = await session.stage({ runId: 'run_ui_1', turnId: 'turn_3', mode: 'preview',
                taskSourceReadGuard: guard, operations: [{ toolCallId: 'preview-call', name: 'vault_process', input: {
                    path: file.path, operation: 'replace', params: { search: 'Green', replace: 'Preview', occurrence: 'first' } } }] });
            await admit(preview);

            expect(getElementsByClass(containerEl, 'pa-operations-request-card')).toHaveLength(1);
            const requestCard = getElementsByClass(containerEl, 'pa-operations-request-card')[0];
            expect(allText(requestCard)).toContain('This request');
            expect(allText(requestCard)).toContain('Updated 1 notes');
            expect(allText(requestCard)).toContain('change.md');
            mountOperationsDiffMock.mountOperationsDiff.mockClear();
            getButtonByText(requestCard, 'View all changes').click();
            await flushPromises();
            expect(allText(requestCard)).toContain('Preview only. Nothing has been changed yet.');
            expect(allText(requestCard)).toContain('Preview');
            expect(mountOperationsDiffMock.mountOperationsDiff).toHaveBeenCalledTimes(2);

            const updatedActual = await session.stage({ runId: 'run_ui_1', turnId: 'turn_4', taskSourceReadGuard: guard,
                operations: [{ toolCallId: 'fourth-call', name: 'vault_process', input: {
                    path: file.path, operation: 'replace', params: { search: 'Green', replace: 'Emerald', occurrence: 'first' } } }] });
            await admit(updatedActual);
            const updatedActualResult = await service.executeOperationsIntentFromAgent({ intentId: updatedActual.id,
                runId: updatedActual.runId, taskSourceReadGuard: guard, signal: call.signal });
            expect(updatedActualResult.state).toBe('completed');
            expect(body).toBe('Emerald kite');
            const updatedPreview = await session.stage({ runId: 'run_ui_1', turnId: 'turn_5', mode: 'preview',
                taskSourceReadGuard: guard, operations: [{ toolCallId: 'second-preview-call', name: 'vault_process', input: {
                    path: file.path, operation: 'replace', params: { search: 'Emerald', replace: 'Second preview', occurrence: 'first' } } }] });
            await admit(updatedPreview);
            await flushPromises();
            expect(mountOperationsDiffMock.mountOperationsDiff).toHaveBeenCalledTimes(2);
            const diffHandles = mountOperationsDiffMock.mountOperationsDiff.mock.results
                .map(result => result.value as { update: jest.Mock });
            expect(diffHandles).toHaveLength(2);
            expect(diffHandles[0]!.update.mock.calls.length).toBeGreaterThan(0);
            expect(diffHandles[1]!.update.mock.calls.length).toBeGreaterThan(0);
            const actualModels = diffHandles[0]!.update.mock.calls
                .map(([options]) => (options as { model: { groups: Array<{ after: string }> } }).model);
            const previewModels = diffHandles[1]!.update.mock.calls
                .map(([options]) => (options as { model: { groups: Array<{ after: string }> } }).model);
            expect(actualModels.some(model => model.groups.some(group => group.after === 'Emerald kite'))).toBe(true);
            expect(previewModels.some(model => model.groups.some(group => group.after === 'Second preview kite'))).toBe(true);

            getButtonByText(requestCard, 'Hide changes').click();
            await flushPromises();
            const undoButton = getElementsByClass(requestCard, 'pa-operations-request-card__undo')[0];
            expect(undoButton.textContent).toBe('Undo');
            expect(undoButton.disabled).toBe(true);
            emitCanonical(call, canonicalEvent({ type: 'turn_end', turnId: 'turn_3', status: 'completed' }));
            emitCanonical(call, canonicalEvent({ type: 'agent_end', scope: 'run', turnId: '__run__', status: 'completed' }));
            call.resolve();
            await waitForTurnCompletion(view);
            expect(undoButton.disabled).toBe(false);
            await undoButton.click();
            await flushPromises();
            expect(allText(requestCard)).toContain("This request's changes were undone");
            expect(allText(requestCard)).toContain('Historical changes');
            getButtonByText(requestCard, 'View undone changes').click();
            await flushPromises();
            const historyLabel = getElementsByClass(requestCard, 'pa-operations-request-card__history-label')[0];
            expect(historyLabel.hidden).toBe(false);
            const historyDetails = getElementsByClass(requestCard, 'pa-operations-request-card__details')[0];
            expect(historyDetails.hidden).toBe(false);
            expect(allText(historyDetails)).toContain('pa-operations-diff__row--delete');
            getButtonByText(requestCard, 'Hide undone changes').click();
            await flushPromises();
            expect(getElementsByClass(requestCard, 'pa-operations-request-card__details')[0].hidden).toBe(true);

            // The committed React preview body survives a same-model refresh
            // (for example the Host busy refresh at a new run's start).
            getButtonByText(requestCard, 'View undone changes').click();
            await flushPromises();
            const previewBody = getElementsByClass(requestCard, 'pa-operations-request-card__preview')[0];
            expect(allText(previewBody)).toContain('pa-operations-diff--request');

            const secondCall = await runPrompt('Change it again in a new request.');
            expect(allText(previewBody)).toContain('pa-operations-diff--request');
            const oldUndoButton = getElementsByClass(containerEl, 'pa-operations-request-card')[0]
                .querySelector('.pa-operations-request-card__undo');
            expect(oldUndoButton?.disabled).toBe(true);
            emitCanonical(secondCall, canonicalEvent({ type: 'agent_start', scope: 'run', turnId: '__run__', runId: 'run_ui_2' }));
            emitCanonical(secondCall, canonicalEvent({ type: 'turn_start', runId: 'run_ui_2' }));
            const nextIntent = await session.stage({ runId: 'run_ui_2', turnId: 'turn_1', taskSourceReadGuard: guard,
                operations: [{ toolCallId: 'next-call', name: 'vault_process', input: {
                    path: file.path, operation: 'replace', params: { search: 'Blue', replace: 'Gold', occurrence: 'first' } } }] });
            emitStageAssistant('turn_1', nextIntent.id, 'vault_process');
            secondCall.options.onOperationsIntentStaged?.(nextIntent);
            expect(getElementsByClass(containerEl, 'pa-operations-request-card')).toHaveLength(2);
            emitCanonical(secondCall, canonicalEvent({ type: 'turn_end', turnId: 'turn_1', status: 'completed' }));
            emitCanonical(secondCall, canonicalEvent({ type: 'agent_end', scope: 'run', turnId: '__run__', status: 'completed' }));
            secondCall.resolve();
            await waitForTurnCompletion(view);
        } finally {
            service.dispose();
            operations.dispose();
        }
    });

    it.each(['same', 'run', 'turn', 'assistant', 'none'] as const)(
        'binds a mixed-batch Operations status query to one original owner (history binding: %s)',
        async bindingCase => {
            const intentId = 'blocked-mixed-intent';
            const collectBinding = (runId: string, turnId: string, assistantId: string) => {
                const names = ['vault_append', 'remove_note_image'] as const;
                const results = names.map((toolName, index): PaAgentMessage => ({
                    role: 'toolResult',
                    id: `${assistantId}-result-${index}`,
                    toolCallId: `${assistantId}-call-${index}`,
                    toolName,
                    isError: false,
                    timestamp: 1,
                    inputLineage: completeInputLineage([{ kind: 'user-text', messageId: 'mixed-user' }]),
                    content: {
                        promptText: OPERATIONS_BLOCKED_MESSAGE,
                        previewText: `Blocked ${toolName} proposal shown for review; no write occurred.`,
                        includeInNextPrompt: true,
                        resultFact: { kind: 'approval_pending', intentId },
                        metadata: {
                            outcome: 'success', intentId, operationCount: 2, staged: true, wrote: false,
                            blockedReason: 'shared_reference', originalLength: OPERATIONS_BLOCKED_MESSAGE.length,
                            observationChars: OPERATIONS_BLOCKED_MESSAGE.length,
                        },
                    },
                }));
                return collectActionStates({ runId, turnId, messages: [{
                    role: 'assistant', id: assistantId, timestamp: 1,
                    content: names.map((name, index) => ({ type: 'toolCall' as const,
                        id: `${assistantId}-call-${index}`, name, input: {} })),
                }, ...results] });
            };
            const original = { runId: 'mixed-run', turnId: 'mixed-turn', assistantId: 'mixed-assistant' };
            const states = collectBinding(original.runId, original.turnId, original.assistantId);
            expect(states).toHaveLength(2);
            expect(states.map(state => state.origin.callId)).toEqual(['mixed-assistant-call-0', 'mixed-assistant-call-1']);
            expect(states.every(state => state.operationsBlockedReason === 'shared_reference')).toBe(true);

            const store = new MemoryChatHistoryStore();
            const manager = new ChatHistoryManager({ store, generateId: () => 'mixed-history-conversation' });
            await manager.initialize();
            let conversation = await manager.startConversation('Prepare a mixed proposal');
            const save = async (turnIndex: number, runId: string, turnId: string, actionStates: typeof states) => {
                conversation = await manager.recordTurn({ conversationId: conversation.id, turnIndex, conversation,
                    userPrompt: 'Prepare a mixed proposal', entry: { kind: 'history',
                        user: { role: 'user', content: 'Prepare a mixed proposal' },
                        assistant: { role: 'assistant', content: 'Blocked proposal ready for review.', actionStates,
                            actionStateBinding: { conversationId: conversation.id, turnIndex, runId, turnId } },
                    } });
            };
            await save(0, original.runId, original.turnId, bindingCase === 'none' ? [] : states);
            if (bindingCase !== 'same' && bindingCase !== 'none') {
                const other = { ...original, [`${bindingCase}Id`]: `other-${bindingCase}` };
                await save(1, other.runId, other.turnId, collectBinding(other.runId, other.turnId, other.assistantId));
            }
            const { view, plugin, containerEl } = createView({ chatHistoryManager: manager, operationsEnabled: true });
            const observation = { intentId, available: true, state: 'blocked', blockedReason: 'shared_reference' as const,
                undoAvailable: false };
            const readOwner = jest.fn((_intentId: string, _runId: string) => observation);
            Object.assign(plugin.createChatService.mock.results[0].value as object, { getVisibleOperationsStatus: readOwner });
            await view.onOpen();
            for (let index = 0; index < 8; index++) await flushPromises();
            if (bindingCase !== 'none') expect(view.chatHistory[1].actionStates).toHaveLength(2);
            getTextArea(containerEl).value = 'Refresh the original blocked operation status';
            void getButtonByText(containerEl, 'Ask').click();
            await flushPromises();
            const call = streamCalls[0];
            const host = call.options.operationsStatus!;
            expect(host.conversationId).toBe(conversation.id);
            const result = await host.read({ intentId });

            if (bindingCase === 'same') {
                expect(result).toEqual(observation);
                expect(readOwner).toHaveBeenCalledTimes(1);
                expect(readOwner).toHaveBeenCalledWith(intentId, original.runId);
            } else {
                expect(result).toEqual({ intentId, available: false, reason: 'not_visible' });
                expect(readOwner).not.toHaveBeenCalled();
            }
            call.resolve();
            await flushPromises();
        },
    );

    it('uses product language for Obsidian Operations read-only tool statuses', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'operations status prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].options.onStatus?.({
            type: 'tool-running',
            tool: 'inspect_obsidian_note',
            message: 'Reading note structure for notes/current.md',
        });
        streamCalls[0].options.onStatus?.({
            type: 'tool-running',
            tool: 'read_canvas_summary',
            message: 'Checking canvas structure for maps/project.canvas',
        });
        streamCalls[0].options.onStatus?.({
            type: 'tool-running',
            tool: 'search_vault_snippets',
            message: 'Searching note snippets for roadmap',
        });
        streamCalls[0].options.onStatus?.({
            type: 'tool-running',
            tool: 'list_vault_tags',
            message: 'Reading vault tags',
        });

        const runningText = allText(containerEl);
        expect(runningText).toContain('Reading note structure...');
        expect(runningText).toContain('Checking canvas structure...');
        expect(runningText).toContain('Searching note snippets...');
        expect(runningText).toContain('Reading tags...');

        streamCalls[0].options.onStatus?.({
            type: 'tool-done',
            tool: 'inspect_obsidian_note',
            message: 'Read note structure: 1 heading(s), 0 task(s), 0 tag(s).',
            sources: [{ path: 'notes/current.md' }],
        });
        streamCalls[0].options.onStatus?.({
            type: 'tool-done',
            tool: 'read_canvas_summary',
            message: 'Read canvas structure: 2 node(s), 1 edge(s).',
            sources: [{ path: 'maps/project.canvas' }],
        });
        streamCalls[0].options.onStatus?.({
            type: 'tool-done',
            tool: 'search_vault_snippets',
            message: 'Found 1 bounded snippet match(es).',
            sources: [{ path: 'notes/roadmap.md' }],
        });
        streamCalls[0].options.onStatus?.({
            type: 'tool-done',
            tool: 'list_vault_tags',
            message: 'Listed 2 vault tag(s).',
            sources: [],
        });

        const text = allText(containerEl);
        expect(text).toContain('Context Used');
        expect(text).toContain('Note structure');
        expect(text).toContain('links/backlinks');
        expect(text).toContain('Canvas structure');
        expect(text).toContain('Note snippets');
        expect(text).toContain('Tags');
        expect(text).toContain('Not a Memory reference');
        expect(text).not.toContain('inspect_obsidian_note');
        expect(text).not.toContain('read_canvas_summary');
        expect(text).not.toContain('search_vault_snippets');
        expect(text).not.toContain('list_vault_tags');
        expect(text).not.toContain('VSS');
        expect(text).not.toContain('RAG');
    });

    it('shows unavailable Obsidian Operations tool results as status-only context', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'operations unavailable prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].options.onStatus?.({
            type: 'tool-done',
            tool: 'list_vault_tags',
            message: 'Vault tags unavailable.',
            sources: [],
            availability: 'unavailable',
        });

        const text = allText(containerEl);
        expect(text).toContain('Tags complete');
        expect(text).toContain('Context Used');
        expect(text).toContain('Tags unavailable');
        expect(text).toContain('Notes context was unavailable for this turn.');
        expect(text).toContain('Status only');
        expect(text).not.toContain('list_vault_tags');
    });

    it('does not mark duplicate read-only tool calls as unavailable context', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'duplicate read-only tool prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].options.onStatus?.({
            type: 'tool-done',
            tool: 'inspect_obsidian_note',
            message: 'Read note structure: 2 heading(s), 2 task(s), 2 tag(s).',
            sources: [{ path: 'obsidian-operations/note-structure-smoke.md' }],
            availability: 'available',
        });
        streamCalls[0].options.onStatus?.({
            type: 'tool-skipped',
            tool: 'inspect_obsidian_note',
            reason: 'Duplicate read-only tool call skipped.',
        });
        streamCalls[0].options.onStatus?.({
            type: 'fallback',
            reason: 'Native tool planning stopped before a final planner action.',
        });

        const text = allText(containerEl);
        expect(text).toContain('Note structure');
        expect(text).toContain('Context already gathered');
        expect(text).toContain('Using gathered context after reaching the planning limit.');
        expect(text).toContain('Context Used');
        expect(text).toContain('Note structure');
        expect(text).not.toContain('Note structure unavailable');
        expect(text).not.toContain('Notes context was unavailable for this turn.');
        expect(text).not.toContain('Context unavailable');
    });

    it('shows gathered-context wording when the planning limit is reached', async () => {
        const { view, containerEl } = createView();
        await view.onOpen();

        getTextArea(containerEl).value = 'loop cap prompt';
        void getButtonByText(containerEl, 'Ask').click();
        await flushPromises();
        streamCalls[0].options.onStatus?.({
            type: 'fallback',
            reason: 'Model turn cap reached; answering from gathered context.',
        });

        expect(allText(containerEl)).toContain('Using gathered context after reaching the planning limit.');
        expect(allText(containerEl)).toContain('Context Used');
        expect(allText(containerEl)).toContain('Using gathered context');
        expect(allText(containerEl)).toContain('planning limit');
    });
});

describe('mobile tab bar auto-hide', () => {
    afterEach(() => {
        jest.clearAllTimers();
        jest.useRealTimers();
    });

    let originalPlatform: { isDesktop: boolean; isMobile: boolean };

    function buildMobileDrawerDOM() {
        const drawerInner = new MockElement('div');
        drawerInner.classList.add('workspace-drawer-inner');
        const tabContainer = new MockElement('div');
        tabContainer.classList.add('workspace-drawer-tab-container');
        drawerInner.appendChild(tabContainer);
        const tabOptions = new MockElement('div');
        tabOptions.classList.add('workspace-drawer-tab-options');
        tabContainer.appendChild(tabOptions);
        const activeTabContent = new MockElement('div');
        activeTabContent.classList.add('workspace-drawer-active-tab-content');
        tabContainer.appendChild(activeTabContent);
        const workspaceLeaf = new MockElement('div');
        workspaceLeaf.classList.add('workspace-leaf');
        activeTabContent.appendChild(workspaceLeaf);
        return { drawerInner, tabContainer, tabOptions, workspaceLeaf };
    }

    function createMobileView() {
        const { drawerInner, tabContainer, tabOptions, workspaceLeaf } = buildMobileDrawerDOM();
        const { view, containerEl, ...rest } = createView();
        workspaceLeaf.appendChild(containerEl);
        return { view, containerEl, drawerInner, tabContainer, tabOptions, ...rest };
    }

    beforeEach(() => {
        const { Platform } = jest.requireMock('obsidian') as { Platform: { isDesktop: boolean; isMobile: boolean } };
        originalPlatform = { ...Platform };
        Platform.isMobile = true;
        Platform.isDesktop = false;

        Object.defineProperty(globalThis, 'window', {
            configurable: true,
            value: {
                requestAnimationFrame: jest.fn((cb: FrameRequestCallback) => { cb(0); return 0; }),
                cancelAnimationFrame: jest.fn(),
            },
        });
        Object.defineProperty(globalThis, 'document', {
            configurable: true,
            value: withMockDomHelpers({
                createElement: (tag: string) => new MockElement(tag),
            }),
        });
        Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: undefined });
        Object.defineProperty(globalThis, 'MutationObserver', { configurable: true, value: undefined });
        Object.defineProperty(globalThis, 'navigator', {
            configurable: true,
            value: { clipboard: { writeText: jest.fn(async () => undefined) } },
        });
    });

    afterEach(() => {
        const { Platform } = jest.requireMock('obsidian') as { Platform: { isDesktop: boolean; isMobile: boolean } };
        Platform.isMobile = originalPlatform.isMobile;
        Platform.isDesktop = originalPlatform.isDesktop;
        jest.useRealTimers();
    });

    it('creates a handle and removes the click listener from tabOptions on teardown', async () => {
        const { view, containerEl, tabOptions, drawerInner } = createMobileView();
        await view.onOpen();

        const handle = walk(containerEl, (el) => el.classList.contains('pa-tab-bar-handle'));
        expect(handle).not.toBeNull();
        expect(drawerInner.classList.contains('pa-chat-drawer-host')).toBe(true);
        const keyboardSpacer = walk(containerEl, (el) => el.classList.contains('pa-chat-keyboard-spacer'));
        expect(keyboardSpacer).not.toBeNull();
        expect(keyboardSpacer!.getAttribute('aria-hidden')).toBe('true');
        expect(containerEl.children).toHaveLength(5);
        expect(containerEl.children[0].classList.contains('llm-chat-container')).toBe(true);
        expect(containerEl.children[1].classList.contains('llm-input')).toBe(true);
        expect(containerEl.children[2]).toBe(handle);
        expect(containerEl.children[3]).toBe(keyboardSpacer);
        expect(containerEl.children[4].classList.contains('pa-chat-notification-area')).toBe(true);

        const listenersBefore = tabOptions.listeners.get('click')?.length ?? 0;
        expect(listenersBefore).toBeGreaterThan(0);

        await view.onClose();

        const listenersAfter = tabOptions.listeners.get('click')?.length ?? 0;
        expect(listenersAfter).toBe(listenersBefore - 1);
        expect(handle!.parentElement).toBeNull();
        expect(drawerInner.classList.contains('pa-chat-drawer-host')).toBe(false);
    });

    it('keeps the mobile shell ordered while the native keyboard spacer is active', async () => {
        const windowListeners = new Map<string, Array<EventListener>>();
        let nextFrameId = 1;
        let frames: AnimationFrameCall[] = [];
        const runLocalAnimationFrames = () => {
            const pending = [...frames];
            frames = [];
            for (const frame of pending) {
                if (!frame.cancelled) frame.callback(frame.id);
            }
        };
        Object.defineProperty(globalThis, 'window', {
            configurable: true,
            value: {
                innerHeight: 900,
                innerWidth: 430,
                requestAnimationFrame: jest.fn((callback: FrameRequestCallback) => {
                    const id = nextFrameId;
                    nextFrameId += 1;
                    frames.push({ id, callback, cancelled: false });
                    return id;
                }),
                cancelAnimationFrame: jest.fn((id: number) => {
                    const frame = frames.find((candidate) => candidate.id === id);
                    if (frame) frame.cancelled = true;
                }),
                addEventListener: jest.fn((type: string, listener: EventListener) => {
                    const listeners = windowListeners.get(type) ?? [];
                    listeners.push(listener);
                    windowListeners.set(type, listeners);
                }),
                removeEventListener: jest.fn(),
            },
        });
        const { view, containerEl } = createMobileView();
        containerEl.boundingRect = { left: 0, top: 0, right: 430, bottom: 900, width: 430, height: 900 };

        await view.onOpen();
        windowListeners.get('keyboardWillShow')?.forEach((listener) => {
            listener({ detail: { keyboardHeight: 336 } } as Event & { detail: { keyboardHeight: number } });
        });
        runLocalAnimationFrames();

        expect(containerEl.style.getPropertyValue('--pa-chat-keyboard-clearance')).toBe('336px');
        expect(containerEl.style.getPropertyValue('--pa-chat-keyboard-accessory-clearance')).toBe('0px');
        expect(containerEl.classList.contains('is-keyboard-open')).toBe(true);
        expect(containerEl.classList.contains('is-keyboard-native-fallback')).toBe(true);
        expect(containerEl.children).toHaveLength(5);
        expect(containerEl.children[0].classList.contains('llm-chat-container')).toBe(true);
        expect(containerEl.children[1].classList.contains('llm-input')).toBe(true);
        expect(containerEl.children[2].classList.contains('pa-tab-bar-handle')).toBe(true);
        expect(containerEl.children[3].classList.contains('pa-chat-keyboard-spacer')).toBe(true);
        expect(containerEl.children[4].classList.contains('pa-chat-notification-area')).toBe(true);

        await view.onClose();
    });

    it('closes an open More menu on outside capture without stealing textarea focus', async () => {
        const documentListeners = new Map<string, Array<(event: { target: MockElement }) => void>>();
        const documentWithFocus = {
            activeElement: null as MockElement | null,
            addEventListener: jest.fn((event: string, listener: (event: { target: MockElement }) => void) => {
                const listeners = documentListeners.get(event) ?? [];
                listeners.push(listener);
                documentListeners.set(event, listeners);
            }),
            removeEventListener: jest.fn((event: string, listener: (event: { target: MockElement }) => void, _capture?: boolean) => {
                const listeners = documentListeners.get(event) ?? [];
                const index = listeners.indexOf(listener);
                if (index !== -1) listeners.splice(index, 1);
                if (listeners.length === 0) documentListeners.delete(event);
            }),
        };
        Object.defineProperty(globalThis, 'document', {
            configurable: true,
            value: withMockDomHelpers(documentWithFocus),
        });
        const { view, containerEl } = createView();
        containerEl.ownerDocument = documentWithFocus as unknown as Document;
        await view.onOpen();

        const moreButton = getButtonByClass(containerEl, 'pa-chat-more-button');
        const composerMenu = getElementByClass(containerEl, 'pa-chat-composer-menu');
        const composerRow = getElementByClass(containerEl, 'pa-chat-composer-row');
        const textArea = getTextArea(containerEl);
        const newChatButton = getButtonByText(composerMenu, 'New Chat');

        moreButton.click();
        expect(composerMenu.hidden).toBe(false);
        expect(documentListeners.get('pointerdown')?.length).toBeGreaterThan(0);

        const outsideCloseListener = (documentListeners.get('pointerdown') ?? [])
            .find(listener => {
                listener({ target: textArea });
                return composerMenu.hidden;
            });
        expect(outsideCloseListener).toBeDefined();
        composerRow.dispatchEvent('pointerdown', {
            target: textArea,
            defaultPrevented: false,
        });
        expect(composerMenu.hidden).toBe(true);
        expect(documentWithFocus.activeElement).toBeNull();
        expect(getTextArea(containerEl)).toBe(textArea);

        moreButton.click();
        expect(composerMenu.hidden).toBe(false);
        for (const listener of documentListeners.get('pointerdown') ?? []) {
            listener({ target: newChatButton });
        }
        expect(composerMenu.hidden).toBe(false);
        newChatButton.click();
        expect(composerMenu.hidden).toBe(true);
        expect(getTextArea(containerEl)).toBe(textArea);

        await view.onClose();
        expect(documentListeners.get('pointerdown') ?? []).not.toContain(outsideCloseListener);
        expect(documentWithFocus.removeEventListener).toHaveBeenCalledWith(
            'pointerdown',
            outsideCloseListener!,
            true,
        );
        expect(documentWithFocus.removeEventListener).toHaveBeenCalledWith(
            'click',
            outsideCloseListener!,
            true,
        );
    });

    it('toggles the accessible tab bar and auto-dismisses it after five seconds', async () => {
        jest.useFakeTimers();
        const { view, containerEl, tabOptions } = createMobileView();
        await view.onOpen();

        const handle = walk(containerEl, (el) => el.classList.contains('pa-tab-bar-handle'))!;
        expect(handle.getAttribute('aria-expanded')).toBe('false');
        expect(handle.getAttribute('aria-label')).toBe('Show tab bar');

        handle.click();
        expect(handle.getAttribute('aria-expanded')).toBe('true');
        expect(handle.getAttribute('aria-label')).toBe('Hide tab bar');
        expect(tabOptions.classList.contains('pa-tab-bar-visible')).toBe(true);

        handle.click();
        expect(handle.getAttribute('aria-expanded')).toBe('false');
        expect(handle.getAttribute('aria-label')).toBe('Show tab bar');
        expect(tabOptions.classList.contains('pa-tab-bar-visible')).toBe(false);

        handle.click();
        expect(tabOptions.classList.contains('pa-tab-bar-visible')).toBe(true);

        jest.advanceTimersByTime(4999);
        expect(tabOptions.classList.contains('pa-tab-bar-visible')).toBe(true);

        jest.advanceTimersByTime(1);
        expect(tabOptions.classList.contains('pa-tab-bar-visible')).toBe(false);
        expect(handle.getAttribute('aria-expanded')).toBe('false');
    });

    it('does not create duplicate handles on re-entry without onClose', async () => {
        const { view, containerEl, tabOptions } = createMobileView();
        await view.onOpen();
        await view.onOpen();

        const handles = walkAll(containerEl, (el) => el.classList.contains('pa-tab-bar-handle'));
        expect(handles).toHaveLength(1);

        const clickListeners = tabOptions.listeners.get('click')?.length ?? 0;
        expect(clickListeners).toBe(1);
    });

});
