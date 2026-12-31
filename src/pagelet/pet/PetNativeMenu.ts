/* Copyright 2023 edonyzpc */

import { Menu } from "obsidian";
import type { MenuPositionDef, MenuItem } from "obsidian";

import type { PetActionItem, PetActionId } from "./types";

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const MENU_PATHS: Record<PetActionId, string> = {
    capture: "M11.2 3.8H6.3Q2.6 3.8 2.6 7.5V15.9Q2.6 19.6 6.3 19.6H14.7Q18.4 19.6 18.4 15.9V10.8 M8.2 14L9 10.8L17.2 2.6Q18.4 1.4 19.6 2.6Q20.8 3.8 19.6 5L11.4 13.2Z",
    review: "M13.1 5.9C13.9 11.1 14.9 12.2 20 13C14.9 13.8 13.9 14.9 13.1 20.1C12.3 14.9 11.3 13.8 6.2 13C11.3 12.2 12.3 11.1 13.1 5.9Z M5.6 1.9V8.3 M2.4 5.1H8.8",
    discover: "M7.05 4.8A2.5 2.5 0 1 1 2.05 4.8A2.5 2.5 0 1 1 7.05 4.8Z M19.95 4.8A2.5 2.5 0 1 1 14.95 4.8A2.5 2.5 0 1 1 19.95 4.8Z M13.5 17.5A2.5 2.5 0 1 1 8.5 17.5A2.5 2.5 0 1 1 13.5 17.5Z M4.55 7.3V8.1C4.55 11.7 11 9.8 11 13.6V15 M17.45 7.3V8.1C17.45 11.7 11 9.8 11 13.6",
    shareCard: "M7.2 8.4H6.45Q3.4 8.4 3.4 11.45V17Q3.4 20.05 6.45 20.05H15.55Q18.6 20.05 18.6 17V11.45Q18.6 8.4 15.55 8.4H14.8 M11 13.6V1.75 M7.45 5.3L11 1.75L14.55 5.3",
};

class QuickMenuSortError extends Error {}

type QuickItem = MenuItem & {
    iconEl: HTMLElement;
    setQuickTitle(short: string, full: string): unknown;
};
type QuickMenu = Menu & {
    useNativeMenu: boolean;
    items: unknown[];
    sort: () => void;
    mapItems: unknown;
};

function setQuickMenuItemIcon(item: QuickItem, action: PetActionItem): void {
    const iconEl = item.iconEl;
    const document = iconEl.ownerDocument;
    const svg = document.createElementNS(SVG_NAMESPACE, "svg");
    svg.setAttribute("viewBox", "0 0 22 22");
    svg.setAttribute("width", "22");
    svg.setAttribute("height", "22");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke-width", "1.65");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");

    const path = document.createElementNS(SVG_NAMESPACE, "path");
    path.setAttribute("d", MENU_PATHS[action.action]);
    svg.appendChild(path);
    iconEl.replaceChildren(svg);
}

function addMenuItems(
    menu: Menu,
    actions: readonly PetActionItem[],
    onAction: (action: PetActionItem) => void,
    quick: boolean,
): void {
    for (const action of actions) {
        menu.addItem((item) => {
            item.setTitle(action.label);
            if (!action.callback) {
                item.setDisabled(true);
            } else {
                item.onClick(() => onAction(action));
            }

            if (!quick) {
                item.setIcon(action.icon);
                return;
            }

            const quickItem = item as QuickItem;
            quickItem.setSection("quick");
            quickItem.setQuickTitle(action.quickTitle, action.label);
            setQuickMenuItemIcon(quickItem, action);
        });
    }
}

function buildFallbackMenu(
    actions: readonly PetActionItem[],
    onAction: (action: PetActionItem) => void,
): Menu {
    const menu = new Menu();
    addMenuItems(menu, actions, onAction, false);
    return menu;
}

function buildMenu(
    actions: readonly PetActionItem[],
    onAction: (action: PetActionItem) => void,
): Menu {
    const menu = new Menu() as QuickMenu;
    const quick = actions.length === 4
        && actions.every((action) => Boolean(action.quickTitle))
        && menu.useNativeMenu === true
        && Array.isArray(menu.items)
        && typeof menu.sort === "function"
        && typeof menu.mapItems === "function";

    if (!quick) {
        addMenuItems(menu, actions, onAction, false);
        return menu;
    }

    try {
        addMenuItems(menu, actions, onAction, true);
        const cells = menu.items.slice();
        if (cells.length !== 4) {
            throw new Error("Native quick menu items are unavailable.");
        }

        menu.addSeparator();
        if (menu.items.length !== 5) {
            throw new Error("Native menu separator is unavailable.");
        }
        const split = menu.items.pop();
        if (split === undefined) {
            throw new Error("Native menu separator is unavailable.");
        }

        const originalSort = menu.sort;
        menu.sort = () => {
            // The host sorts before presentation; give it only the four cells.
            const splitIndex = menu.items.indexOf(split);
            if (splitIndex >= 0) menu.items.splice(splitIndex, 1);

            try {
                originalSort.call(menu);
            } catch {
                throw new QuickMenuSortError();
            }

            if (
                menu.items.length !== cells.length
                || cells.some((cell, index) => menu.items[index] !== cell)
            ) {
                throw new QuickMenuSortError();
            }
            menu.items.splice(2, 0, split);
            // Keep split until pick so later host sorts can regroup it again.
        };
        return menu;
    } catch {
        return buildFallbackMenu(actions, onAction);
    }
}

export function showPetNativeMenu(
    actions: readonly PetActionItem[],
    position: MenuPositionDef,
    onAction: (action: PetActionItem) => void,
): void {
    const menu = buildMenu(actions, onAction);
    try {
        menu.showAtPosition(position);
    } catch (error) {
        if (!(error instanceof QuickMenuSortError)) throw error;

        const fallback = buildFallbackMenu(actions, onAction);
        fallback.showAtPosition(position);
    }
}
