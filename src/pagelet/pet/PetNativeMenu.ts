/* Copyright 2023 edonyzpc */

import { Menu } from "obsidian";
import type { MenuPositionDef, MenuItem } from "obsidian";

import { createPetActionIcon } from "./PetArtwork";
import type { PetActionItem } from "./types";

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
    item.iconEl.replaceChildren(createPetActionIcon(item.iconEl.ownerDocument, action.action));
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
    const quick = actions.length === 3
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
        if (cells.length !== 3) {
            throw new Error("Native quick menu items are unavailable.");
        }

        menu.addSeparator();
        if (menu.items.length !== 4) {
            throw new Error("Native menu separator is unavailable.");
        }
        const split = menu.items.pop();
        if (split === undefined) {
            throw new Error("Native menu separator is unavailable.");
        }

        const originalSort = menu.sort;
        menu.sort = () => {
            // The host sorts before presentation; give it only the three cells.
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
            // Two cells then the separator keep a balanced 2+1 native grid for
            // three actions. Keep split until pick so later host sorts can
            // regroup it again.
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
