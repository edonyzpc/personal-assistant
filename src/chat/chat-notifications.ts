import { setIcon } from 'obsidian';
import type { ChatMemoryCard, ChatNotificationTarget } from '../memory/MemoryStatusPort';

type TimerWindow = {
    setTimeout: (handler: () => void, timeout: number) => unknown;
    clearTimeout: (handle: unknown) => void;
};

type LayoutWindow = {
    innerWidth?: number;
    innerHeight?: number;
    visualViewport?: {
        width: number;
        height: number;
        offsetLeft: number;
        offsetTop: number;
    };
};

interface TimedNotification {
    element: HTMLElement;
    timer: unknown;
    dueAt: number;
}

interface ChatNotificationTargetState extends ChatNotificationTarget {
    disposed: boolean;
}

interface ChatNotificationLayoutAnchors {
    messageArea: HTMLElement;
    input: HTMLElement;
}

interface MemoryCardElements {
    element: HTMLElement;
    title: HTMLElement;
    close: HTMLButtonElement;
    body: HTMLElement;
    summary: HTMLElement;
    details: HTMLElement;
    notes: HTMLElement;
    progress: HTMLElement;
    progressMessage: HTMLElement;
    progressCount: HTMLElement;
    progressTrack: HTMLElement;
    progressFill: HTMLElement;
    progressAnnouncer: HTMLElement;
    cancel: HTMLButtonElement;
}

interface NotificationBounds {
    top: number;
    right: number;
    left: number;
    bottom: number;
}

interface LayoutRect {
    left: number;
    top: number;
    right: number;
    bottom: number;
}

export interface ChatNotificationLabels {
    close: () => string;
    cancel: () => string;
    noticeTitle: () => string;
}

type MemoryProgress = NonNullable<ChatMemoryCard['progress']>;

const SHORT_NOTICE_DURATION = 3000;
const DEFAULT_NOTICE_DURATION = 5000;

export class ChatNotifications {
    private currentTarget: ChatNotificationTargetState | null = null;
    private disposedTarget: ChatNotificationTargetState | null = null;
    private container: HTMLElement | null = null;
    private area: HTMLElement | null = null;
    private ownerWindow: TimerWindow | null = null;
    private layoutAnchors: ChatNotificationLayoutAnchors | null = null;
    private layoutObserver: ResizeObserver | null = null;
    private visible = false;
    private shortNotice: TimedNotification | null = null;
    private readonly importantNotices = new Set<TimedNotification>();
    private memoryCard: ChatMemoryCard | null = null;
    private memoryCardElements: MemoryCardElements | null = null;
    private memoryProgress: MemoryProgress | null = null;
    private lastProgressStage: string | null = null;
    private memoryKeydownHandler: ((event: KeyboardEvent) => void) | null = null;
    private closeFocusTarget: HTMLElement | null = null;

    constructor(private readonly labels: ChatNotificationLabels) {}

    get target(): ChatNotificationTarget {
        return this.currentTarget ?? this.disposedTarget ?? this.createTarget();
    }

    get isAttached(): boolean {
        return this.area !== null;
    }

    get targetDisposed(): boolean {
        return this.currentTarget === null && this.disposedTarget !== null;
    }

    createTarget(): ChatNotificationTarget {
        if (this.currentTarget) return this.currentTarget;
        const target: ChatNotificationTargetState = {
            disposed: false,
            notify: (message, duration) => {
                if (target.disposed) return false;
                return this.notify(message, duration);
            },
            showMemory: card => {
                if (target.disposed) return;
                this.showMemory(card);
            },
        };
        this.currentTarget = target;
        this.disposedTarget = null;
        return target;
    }

    attach(container: HTMLElement, anchors: ChatNotificationLayoutAnchors): void {
        this.container = container;
        this.layoutAnchors = anchors;
        this.ownerWindow = getWindow(container.ownerDocument);
        this.createTarget();
        const area = container.createDiv({ cls: 'pa-chat-notification-area' });
        area.setAttribute('aria-live', 'off');
        area.setAttribute('aria-hidden', 'false');
        this.area = area;
        this.observeLayout();
        this.updateBounds();
    }

    setVisible(visible: boolean): void {
        if (this.visible === visible) return;
        this.visible = visible;
        if (!visible) this.clearShortNotice();
        this.updateBounds();
    }

    rebind(document: Document | null): void {
        if (!this.container || !this.area) return;
        const nextWindow = getWindow(document);
        if (nextWindow === this.ownerWindow) {
            this.updateBounds();
            return;
        }
        const previousWindow = this.ownerWindow;
        this.ownerWindow = nextWindow;
        const timed = [this.shortNotice, ...this.importantNotices].filter(Boolean) as TimedNotification[];
        for (const notice of timed) {
            previousWindow?.clearTimeout(notice.timer);
            notice.timer = undefined;
            if (!nextWindow || notice.dueAt - Date.now() <= 0) {
                this.removeTimedNotice(notice);
                continue;
            }
            notice.timer = nextWindow.setTimeout(() => this.removeTimedNotice(notice), notice.dueAt - Date.now());
        }
        this.updateBounds();
    }

    setCloseFocusTarget(element: HTMLElement | null): void {
        this.closeFocusTarget = element;
    }

    clearConversationNotices(): void {
        this.clearShortNotice();
        for (const notice of [...this.importantNotices]) this.removeTimedNotice(notice);
    }

    notify(message: string, duration = DEFAULT_NOTICE_DURATION): boolean {
        if (!this.canDisplay()) return false;
        this.updateBounds();
        if (!this.hasVisibleIntersection()) return false;
        if (duration === SHORT_NOTICE_DURATION) this.showShortNotice(message);
        else this.showImportantNotice(message, duration);
        return true;
    }

    showMemory(card: ChatMemoryCard | null): void {
        if (!card) {
            this.clearMemoryCard(false);
            return;
        }
        if (!this.area || this.currentTarget?.disposed === true) return;
        if (!this.canDisplay() && !this.memoryCardElements) return;
        this.updateBounds();
        this.renderMemoryCard(card);
    }

    dispose(): void {
        const target = this.currentTarget;
        if (target) {
            target.disposed = true;
            this.disposedTarget = target;
            this.currentTarget = null;
        }
        this.clearShortNotice();
        for (const notice of [...this.importantNotices]) this.removeTimedNotice(notice);
        this.clearMemoryCard(true);
        this.closeFocusTarget = null;
        this.layoutObserver?.disconnect();
        this.layoutObserver = null;
        this.layoutAnchors = null;
        if (this.area?.parentElement) this.area.parentElement.removeChild(this.area);
        this.area = null;
        this.container = null;
        this.ownerWindow = null;
        this.visible = false;
    }

    private canDisplay(): boolean {
        return this.visible && this.container?.isConnected === true && this.area !== null;
    }

    private hasVisibleIntersection(): boolean {
        if (!this.area) return false;
        const areaRect = this.area.getBoundingClientRect();
        const viewportRect = getViewportRect(this.area.ownerDocument);
        const hasHorizontalOverlap = Math.min(areaRect.right, viewportRect.right)
            > Math.max(areaRect.left, viewportRect.left);
        const hasVerticalOverlap = Math.min(areaRect.bottom, viewportRect.bottom)
            > Math.max(areaRect.top, viewportRect.top);
        return hasHorizontalOverlap && hasVerticalOverlap;
    }

    private showShortNotice(message: string): void {
        const area = this.area;
        if (!area) return;
        if (!this.shortNotice) {
            const element = this.createNotificationElement('pa-chat-notification--short', 'status');
            const icon = element.createSpan({ cls: 'pa-chat-notification__icon' });
            setIcon(icon, 'check');
            icon.setAttribute('aria-hidden', 'true');
            element.createSpan({ cls: 'pa-chat-notification__text' }).textContent = message;
            this.shortNotice = { element, timer: undefined, dueAt: 0 };
        } else {
            const text = this.shortNotice.element.querySelector('.pa-chat-notification__text');
            (text ?? this.shortNotice.element).textContent = message;
        }
        if (area.children[0] !== this.shortNotice.element) {
            area.insertBefore(this.shortNotice.element, area.children[0] ?? null);
        }
        this.scheduleTimedNotice(this.shortNotice, SHORT_NOTICE_DURATION);
    }

    private showImportantNotice(message: string, duration: number): void {
        if (!this.area) return;
        const element = this.createNotificationElement('pa-chat-notification--important', 'status');
        element.setAttribute('aria-live', 'polite');
        const header = this.createChild(element, 'header', 'pa-chat-notification__header');
        const icon = this.createChild(header, 'span', 'pa-chat-notification__icon');
        setIcon(icon, 'alert-triangle');
        icon.setAttribute('aria-hidden', 'true');
        this.createChild(header, 'span', 'pa-chat-notification__title').textContent = this.labels.noticeTitle();
        const close = this.createChild(header, 'button', 'pa-chat-notification__close');
        close.setAttribute('type', 'button');
        close.setAttribute('aria-label', this.labels.close());
        close.setAttribute('title', this.labels.close());
        close.textContent = '×';
        const body = this.createChild(element, 'div', 'pa-chat-notification__body');
        body.textContent = message;
        const notice: TimedNotification = { element, timer: undefined, dueAt: 0 };
        close.onclick = () => this.removeTimedNotice(notice);
        this.importantNotices.add(notice);
        this.scheduleTimedNotice(notice, duration);
    }

    private createNotificationElement(className: string, role: string): HTMLElement {
        const area = this.area;
        if (!area) throw new Error('chat notification area is not attached');
        const element = area.createDiv({ cls: `pa-chat-notification ${className}` });
        element.setAttribute('role', role);
        element.setAttribute('aria-live', 'polite');
        return element;
    }

    private createChild<K extends keyof HTMLElementTagNameMap>(
        parent: HTMLElement,
        tagName: K,
        className: string,
    ): HTMLElementTagNameMap[K] {
        return parent.createEl(tagName, { cls: className });
    }

    private observeLayout(): void {
        if (typeof ResizeObserver !== 'function') return;
        const observer = new ResizeObserver(() => this.updateBounds());
        observer.observe(this.container!);
        if (this.layoutAnchors) {
            observer.observe(this.layoutAnchors.messageArea);
            observer.observe(this.layoutAnchors.input);
        }
        this.layoutObserver = observer;
    }

    private updateBounds(): void {
        if (!this.container || !this.area) return;
        const bounds = calculateNotificationBounds(this.container, this.layoutAnchors);
        this.area.style.setProperty('--pa-chat-notification-top', `${bounds.top}px`);
        this.area.style.setProperty('--pa-chat-notification-right', `${bounds.right}px`);
        this.area.style.setProperty('--pa-chat-notification-left', `${bounds.left}px`);
        this.area.style.setProperty('--pa-chat-notification-bottom', `${bounds.bottom}px`);
    }

    private scheduleTimedNotice(notice: TimedNotification, duration: number): void {
        this.ownerWindow?.clearTimeout(notice.timer);
        notice.dueAt = Date.now() + duration;
        notice.timer = this.ownerWindow?.setTimeout(() => this.removeTimedNotice(notice), duration);
    }

    private clearShortNotice(): void {
        if (!this.shortNotice) return;
        this.removeTimedNotice(this.shortNotice);
    }

    private removeTimedNotice(notice: TimedNotification): void {
        this.ownerWindow?.clearTimeout(notice.timer);
        notice.timer = undefined;
        notice.element.remove();
        if (this.shortNotice === notice) this.shortNotice = null;
        this.importantNotices.delete(notice);
    }

    private renderMemoryCard(card: ChatMemoryCard): void {
        let view = this.memoryCardElements;
        if (!view) {
            view = this.createMemoryCard();
            this.memoryCardElements = view;
        }
        this.memoryCard = card;
        this.updateMemoryCard(view, card);
    }

    private createMemoryCard(): MemoryCardElements {
        const element = this.createNotificationElement('pa-chat-notification--memory', 'region');
        element.setAttribute('aria-live', 'off');
        this.memoryKeydownHandler = event => this.handleMemoryCardKeydown(event);
        element.addEventListener('keydown', this.memoryKeydownHandler);

        const header = this.createChild(element, 'header', 'pa-chat-notification__header');
        const icon = this.createChild(header, 'span', 'pa-chat-notification__icon');
        setIcon(icon, 'brain');
        icon.setAttribute('aria-hidden', 'true');
        const title = this.createChild(header, 'span', 'pa-chat-notification__title');
        const close = this.createChild(header, 'button', 'pa-chat-notification__close');
        close.setAttribute('type', 'button');
        close.setAttribute('aria-label', this.labels.close());
        close.setAttribute('title', this.labels.close());
        close.textContent = '×';
        close.onclick = () => this.clearMemoryCard(true);

        const body = this.createChild(element, 'div', 'pa-chat-notification__body');
        const summary = this.createChild(body, 'p', 'pa-chat-notification__summary');
        const details = this.createChild(body, 'div', 'pa-chat-notification__details');
        const notes = this.createChild(body, 'ul', 'pa-chat-notification__notes');
        const progress = this.createChild(body, 'div', 'pa-chat-notification__progress');
        const progressMessage = this.createChild(progress, 'div', 'pa-chat-notification__progress-message');
        progressMessage.setAttribute('aria-live', 'off');
        const progressCount = this.createChild(progress, 'div', 'pa-chat-notification__progress-count');
        const progressTrack = this.createChild(progress, 'div', 'pa-chat-notification__progress-track');
        progressTrack.setAttribute('role', 'progressbar');
        progressTrack.setAttribute('aria-valuemin', '0');
        const progressFill = this.createChild(progressTrack, 'div', 'pa-chat-notification__progress-fill');
        progressFill.setAttribute('aria-hidden', 'true');
        const progressAnnouncer = this.createChild(progress, 'div', 'pa-sr-only pa-chat-notification__progress-announcer');
        progressAnnouncer.setAttribute('role', 'status');
        progressAnnouncer.setAttribute('aria-live', 'polite');
        const cancel = this.createChild(progress, 'button', 'pa-chat-notification__cancel');
        cancel.setAttribute('type', 'button');
        cancel.textContent = this.labels.cancel();
        cancel.onclick = () => {
            if (cancel.disabled) return;
            this.memoryProgress?.onCancel?.();
        };

        summary.hidden = true;
        details.hidden = true;
        notes.hidden = true;
        progress.hidden = true;
        progressCount.hidden = true;
        progressTrack.hidden = true;
        cancel.hidden = true;
        return { element, title, close, body, summary, details, notes, progress,
            progressMessage, progressCount, progressTrack, progressFill, progressAnnouncer, cancel };
    }

    private updateMemoryCard(view: MemoryCardElements, card: ChatMemoryCard): void {
        view.element.setAttribute('aria-label', card.title);
        view.title.textContent = card.title;
        view.summary.hidden = !card.summary;
        view.summary.textContent = card.summary;
        setElementTone(view.summary, card.summaryTone, 'pa-chat-notification__summary');
        view.details.hidden = card.details.length === 0;
        updateDetailElements(view.details, card.details);
        view.notes.hidden = card.notes.length === 0;
        updateNoteElements(view.notes, card.notes);
        this.updateProgress(view, card.progress);
    }

    private updateProgress(view: MemoryCardElements, progress: MemoryProgress | undefined): void {
        view.progress.hidden = !progress;
        if (!progress) {
            this.memoryProgress = null;
            this.lastProgressStage = null;
            view.progressAnnouncer.textContent = '';
            view.progressCount.hidden = true;
            view.progressTrack.hidden = true;
            view.cancel.hidden = true;
            return;
        }

        this.memoryProgress = progress;
        view.progressMessage.textContent = progress.message;
        const stage = progressStage(progress.message);
        if (stage !== this.lastProgressStage) {
            view.progressAnnouncer.textContent = stage;
            this.lastProgressStage = stage;
        }

        const hasCount = Number.isFinite(progress.done) && Number.isFinite(progress.total)
            && (progress.total ?? 0) > 0 && (progress.done ?? 0) >= 0;
        const total = hasCount ? progress.total! : 0;
        const done = hasCount ? Math.min(progress.done!, total) : 0;
        const countAlreadyInMessage = hasCount && messageIncludesCount(progress.message, done, total);
        view.progressCount.hidden = !hasCount || countAlreadyInMessage;
        if (hasCount && !countAlreadyInMessage) view.progressCount.textContent = `${done}/${total}`;
        view.progressTrack.hidden = !hasCount;
        if (hasCount) {
            view.progressTrack.setAttribute('aria-valuemax', String(total));
            view.progressTrack.setAttribute('aria-valuenow', String(done));
            view.progressTrack.setAttribute('aria-label', progress.message);
            view.progressFill.style.setProperty('width', `${Math.round((done / total) * 100)}%`);
        }

        const canCancel = typeof progress.onCancel === 'function';
        view.cancel.hidden = !canCancel;
        view.cancel.disabled = progress.cancelDisabled === true;
    }

    private handleMemoryCardKeydown(event: KeyboardEvent): void {
        if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return;
        const document = this.container?.ownerDocument;
        const activeElement = document?.activeElement;
        const memoryCardElement = this.memoryCardElements?.element;
        if (!memoryCardElement || !activeElement || !memoryCardElement.contains(activeElement)) return;
        event.preventDefault();
        this.clearMemoryCard(true);
    }

    private clearMemoryCard(callClose: boolean): void {
        const card = this.memoryCard;
        const view = this.memoryCardElements;
        this.memoryCard = null;
        this.memoryCardElements = null;
        this.memoryProgress = null;
        this.lastProgressStage = null;
        if (view) {
            if (this.memoryKeydownHandler) view.element.removeEventListener('keydown', this.memoryKeydownHandler);
            this.memoryKeydownHandler = null;
            view.element.remove();
        }
        if (callClose) {
            card?.onClose?.();
            const focusTarget = this.closeFocusTarget;
            this.closeFocusTarget = null;
            focusTarget?.focus({ preventScroll: true });
        }
    }
}

function setElementTone(
    element: HTMLElement,
    tone: 'warning' | 'danger' | undefined,
    className: string,
): void {
    element.classList.remove(`${className}--warning`, `${className}--danger`);
    if (tone) element.classList.add(`${className}--${tone}`);
}

function updateDetailElements(
    container: HTMLElement,
    details: ChatMemoryCard['details'],
): void {
    while (container.children.length > details.length) {
        container.removeChild(container.children[container.children.length - 1]!);
    }
    details.forEach((detail, index) => {
        let item = container.children[index] as HTMLElement | undefined;
        if (!item) {
            item = container.createDiv({ cls: 'pa-chat-notification__detail' });
            item.createSpan({ cls: 'pa-chat-notification__detail-label' });
            item.createSpan({ cls: 'pa-chat-notification__detail-value' });
        }
        setElementTone(item, detail.tone, 'pa-chat-notification__detail');
        (item.children[0] as HTMLElement).textContent = detail.label;
        (item.children[1] as HTMLElement).textContent = detail.value;
    });
}

function updateNoteElements(container: HTMLElement, notes: readonly string[]): void {
    while (container.children.length > notes.length) {
        container.removeChild(container.children[container.children.length - 1]!);
    }
    notes.forEach((note, index) => {
        let item = container.children[index] as HTMLElement | undefined;
        if (!item) item = container.createEl('li', { cls: 'pa-chat-notification__note' });
        item.textContent = note;
    });
}

function progressStage(message: string): string {
    const stage = message.replace(/\b\d+(?:\s*\/\s*\d+)?\b/g, '').replace(/\s+/g, ' ').trim();
    return stage || message;
}

function messageIncludesCount(message: string, done: number, total: number): boolean {
    return new RegExp(`${done}\\s*(?:/|of)\\s*${total}`, 'i').test(message);
}

function calculateNotificationBounds(
    container: HTMLElement,
    anchors: ChatNotificationLayoutAnchors | null,
): NotificationBounds {
    const containerRect = container.getBoundingClientRect();
    const panelRect = anchors?.messageArea.getBoundingClientRect() ?? containerRect;
    const inputRect = anchors?.input.getBoundingClientRect() ?? containerRect;
    const viewportRect = getViewportRect(container.ownerDocument);
    const topEdge = Math.max(panelRect.top, viewportRect.top);
    const leftEdge = Math.max(panelRect.left, viewportRect.left);
    const rightEdge = Math.min(panelRect.right, viewportRect.right);
    const bottomEdge = Math.min(inputRect.top, viewportRect.bottom);
    return {
        top: Math.max(12, Math.round(topEdge + 12 - containerRect.top)),
        right: Math.max(12, Math.round(containerRect.right - (rightEdge - 12))),
        left: Math.max(12, Math.round(leftEdge + 12 - containerRect.left)),
        bottom: Math.max(12, Math.round(containerRect.bottom - (bottomEdge - 12))),
    };
}

function getViewportRect(document: Document | null): LayoutRect {
    const window = document?.defaultView as LayoutWindow | null | undefined;
    const visualViewport = window?.visualViewport;
    if (visualViewport && Number.isFinite(visualViewport.width) && Number.isFinite(visualViewport.height)) {
        return {
            left: visualViewport.offsetLeft,
            top: visualViewport.offsetTop,
            right: visualViewport.offsetLeft + visualViewport.width,
            bottom: visualViewport.offsetTop + visualViewport.height,
        };
    }
    const width = window?.innerWidth ?? document?.documentElement?.clientWidth ?? 0;
    const height = window?.innerHeight ?? document?.documentElement?.clientHeight ?? 0;
    return { left: 0, top: 0, right: width, bottom: height };
}

function getWindow(document: Document | null): TimerWindow | null {
    const candidate = document?.defaultView as TimerWindow | null | undefined;
    if (candidate && typeof candidate.setTimeout === 'function' && typeof candidate.clearTimeout === 'function') {
        return candidate;
    }
    const globalWindow = globalThis as unknown as TimerWindow;
    return typeof globalWindow.setTimeout === 'function' && typeof globalWindow.clearTimeout === 'function'
        ? globalWindow
        : null;
}
