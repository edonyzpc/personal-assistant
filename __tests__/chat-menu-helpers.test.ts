import { describe, expect, it, jest } from '@jest/globals';
import { updateChatMenuAvailableWidth } from '../src/chat/menu-helpers';

jest.mock('obsidian');

function createMenu({ paneLeft = 800, paneRight = 1100, menuLeft = 780, menuRight = 1080,
    viewport = 1200, message = false, growsRight = false, hidden = false,
    classes = [] as string[], paneTop = 0, anchorTop = 500, viewportTop = 0 } = {}) {
    const bounds = { left: paneLeft, right: paneRight, top: paneTop };
    const setProperty = jest.fn();
    const menu = {
        hidden,
        ownerDocument: { defaultView: { innerWidth: viewport, visualViewport: { offsetTop: viewportTop } } },
        parentElement: { getBoundingClientRect: () => ({ top: anchorTop }) },
        classList: { contains: (className: string) =>
            (message && className === 'pa-chat-message-menu') || classes.includes(className) },
        closest: (selector: string) => {
            if (selector === '.llm-message.assistant, .llm-message.system') return growsRight ? {} : null;
            if (selector === '.llm-chat-container' && !message) return null;
            return { getBoundingClientRect: () => bounds };
        },
        getBoundingClientRect: () => ({ left: menuLeft, right: menuRight }),
        style: { setProperty },
    } as unknown as HTMLElement;
    return { menu, bounds, setProperty };
}

describe('anchored chat menu width', () => {
    it('bounds left More and right usage menus by their actual anchors', () => {
        const more = createMenu({ classes: ['pa-chat-composer-menu'], paneTop: 30, anchorTop: 160, viewportTop: 55 });
        updateChatMenuAvailableWidth(more.menu);
        expect(more.setProperty).toHaveBeenLastCalledWith('--pa-chat-menu-available-width', '312px');
        expect(more.setProperty).toHaveBeenCalledWith('--pa-chat-menu-available-height', '71px');

        const usage = createMenu({ classes: ['pa-chat-context-usage-menu'] });
        updateChatMenuAvailableWidth(usage.menu);
        expect(usage.setProperty).toHaveBeenLastCalledWith('--pa-chat-menu-available-width', '272px');
    });

    it('recomputes an open usage menu when its pane shrinks and grows again', () => {
        const { menu, bounds, setProperty } = createMenu({ classes: ['pa-chat-context-usage-menu'] });
        bounds.left = 950;
        updateChatMenuAvailableWidth(menu);
        expect(setProperty).toHaveBeenLastCalledWith('--pa-chat-menu-available-width', '122px');
        bounds.left = 700;
        updateChatMenuAvailableWidth(menu);
        expect(setProperty).toHaveBeenLastCalledWith('--pa-chat-menu-available-width', '372px');
    });

    it.each([false, true])('bounds message menus on their actual opening side (grows right: %s)', (growsRight) => {
        const { menu, setProperty } = createMenu({ message: true, growsRight, menuLeft: 830, menuRight: 970 });
        updateChatMenuAvailableWidth(menu);
        expect(setProperty).toHaveBeenLastCalledWith('--pa-chat-menu-available-width', growsRight ? '262px' : '162px');
    });

    it.each([
        'pa-chat-create-image-source-menu',
        'pa-chat-create-image-options-menu',
    ])('bounds rightward Create-image popovers without changing the leftward usage menu (%s)', (className) => {
        const geometry = { paneLeft: 0, paneRight: 320, menuLeft: 120, menuRight: 400, viewport: 320 };
        const rightward = createMenu({ ...geometry, classes: [className] });
        updateChatMenuAvailableWidth(rightward.menu);
        expect(rightward.setProperty).toHaveBeenLastCalledWith('--pa-chat-menu-available-width', '188px');

        const leftward = createMenu({ ...geometry, classes: ['pa-chat-context-usage-menu'] });
        updateChatMenuAvailableWidth(leftward.menu);
        expect(leftward.setProperty).toHaveBeenLastCalledWith('--pa-chat-menu-available-width', '388px');
    });

    it('bounds compact Memory as a rightward menu at the left More anchor', () => {
        const { menu, setProperty } = createMenu({
            paneLeft: 0,
            paneRight: 320,
            viewport: 320,
            menuLeft: 10,
            menuRight: 250,
            classes: ['pa-chat-memory-menu', 'pa-chat-compact-memory-menu'],
        });
        updateChatMenuAvailableWidth(menu);
        expect(setProperty).toHaveBeenLastCalledWith('--pa-chat-menu-available-width', '298px');
    });

    it('bounds an image-task menu leftward even inside an assistant message', () => {
        const { menu, setProperty } = createMenu({
            message: true,
            growsRight: true,
            menuLeft: 760,
            menuRight: 1088,
            classes: ['pa-chat-image-task-card__menu'],
        });
        updateChatMenuAvailableWidth(menu);
        expect(setProperty).toHaveBeenLastCalledWith('--pa-chat-menu-available-width', '280px');
    });

    it('intersects pane bounds with a smaller viewport', () => {
        const { menu, setProperty } = createMenu({ paneLeft: -40, paneRight: 500, menuLeft: 20,
            menuRight: 400, viewport: 320, message: true, growsRight: true });
        updateChatMenuAvailableWidth(menu);
        expect(setProperty).toHaveBeenLastCalledWith('--pa-chat-menu-available-width', '288px');
    });

    it('does not measure or update closed menus', () => {
        const { menu, setProperty } = createMenu({ hidden: true });
        updateChatMenuAvailableWidth(menu);
        expect(setProperty).not.toHaveBeenCalled();
    });
});
