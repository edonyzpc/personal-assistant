import {
    PAGELET_DISCOVER_COMMAND_ID,
    PAGELET_GRAPH_DISCOVERY_COMMAND_ID,
    PAGELET_MAINTENANCE_REVIEW_COMMAND_ID,
    PAGELET_OPEN_DETAIL_COMMAND_ID,
    PAGELET_MOVE_PET_COMMAND_ID,
    PAGELET_TOGGLE_HINTS_COMMAND_ID,
    PAGELET_TOGGLE_PET_COMMAND_ID,
    registerPageletCommands,
    type PageletCommandCallbacks,
} from "../src/pagelet/commands";
import { pageletT } from "../src/locales/pagelet";

interface RegisteredCommand {
    id: string;
    name: string;
    callback: () => void;
}

function makeHost(): { registered: RegisteredCommand[]; addCommand: (command: RegisteredCommand) => void } {
    const registered: RegisteredCommand[] = [];
    return {
        registered,
        addCommand(command: RegisteredCommand): void {
            registered.push(command);
        },
    };
}

function makeCallbacks(): PageletCommandCallbacks {
    return {
        onOpenDetail: jest.fn(),
        onDiscover: jest.fn(),
        onMaintenanceReview: jest.fn(),
        onGraphDiscovery: jest.fn(),
        onToggleProactiveHints: jest.fn(),
        onMovePetCorner: jest.fn(),
        onTogglePetVisibility: jest.fn(),
    };
}

describe("registerPageletCommands", () => {
    it("registers current Pagelet commands without retired aliases or duplicate names", () => {
        const host = makeHost();
        const callbacks = makeCallbacks();

        registerPageletCommands(host, callbacks);

        expect(host.registered.map((command) => command.id)).toEqual(expect.arrayContaining([
            PAGELET_OPEN_DETAIL_COMMAND_ID,
            PAGELET_DISCOVER_COMMAND_ID,
            PAGELET_MAINTENANCE_REVIEW_COMMAND_ID,
            PAGELET_GRAPH_DISCOVERY_COMMAND_ID,
            PAGELET_TOGGLE_HINTS_COMMAND_ID,
            PAGELET_MOVE_PET_COMMAND_ID,
            PAGELET_TOGGLE_PET_COMMAND_ID,
        ]));
        const registeredIds = host.registered.map((command) => command.id);
        for (const retiredId of [
            "pa-pagelet:open-prepared-review",
            "pa-pagelet:review-current",
            "pa-pagelet:quick-review",
            "pa-pagelet:quiet-recall",
            "pa-pagelet:scope-recap",
            "pa-pagelet:preload-status",
            "pa-pagelet:background-preparation-status",
            "pa-pagelet:clear-scope-recap-cache",
            "pa-pagelet:weekly-review",
            "pa-pagelet:periodic-summary",
        ]) {
            expect(registeredIds).not.toContain(retiredId);
        }

        expect(new Set(host.registered.map((command) => command.id)).size).toBe(host.registered.length);
        expect(new Set(host.registered.map((command) => command.name)).size).toBe(host.registered.length);
    });

    it("dispatches commands to the provided callbacks", () => {
        const host = makeHost();
        const callbacks = makeCallbacks();

        registerPageletCommands(host, callbacks);
        host.registered.find((command) => command.id === PAGELET_OPEN_DETAIL_COMMAND_ID)?.callback();
        host.registered.find((command) => command.id === PAGELET_DISCOVER_COMMAND_ID)?.callback();
        host.registered.find((command) => command.id === PAGELET_MAINTENANCE_REVIEW_COMMAND_ID)?.callback();
        host.registered.find((command) => command.id === PAGELET_GRAPH_DISCOVERY_COMMAND_ID)?.callback();
        host.registered.find((command) => command.id === PAGELET_TOGGLE_HINTS_COMMAND_ID)?.callback();
        host.registered.find((command) => command.id === PAGELET_MOVE_PET_COMMAND_ID)?.callback();
        host.registered.find((command) => command.id === PAGELET_TOGGLE_PET_COMMAND_ID)?.callback();

        expect(callbacks.onOpenDetail).toHaveBeenCalledTimes(1);
        expect(callbacks.onDiscover).toHaveBeenCalledTimes(1);
        expect(callbacks.onMaintenanceReview).toHaveBeenCalledTimes(1);
        expect(callbacks.onGraphDiscovery).toHaveBeenCalledTimes(1);
        expect(callbacks.onToggleProactiveHints).toHaveBeenCalledTimes(1);
        expect(callbacks.onMovePetCorner).toHaveBeenCalledTimes(1);
        expect(callbacks.onTogglePetVisibility).toHaveBeenCalledTimes(1);
    });

    it("registers the single canonical discovery command with localized production copy", () => {
        const englishHost = makeHost();
        const chineseHost = makeHost();

        registerPageletCommands(englishHost, makeCallbacks(), "en");
        registerPageletCommands(chineseHost, makeCallbacks(), "zh");

        const englishName = englishHost.registered.find(
            (command) => command.id === PAGELET_DISCOVER_COMMAND_ID,
        )?.name;
        const chineseName = chineseHost.registered.find(
            (command) => command.id === PAGELET_DISCOVER_COMMAND_ID,
        )?.name;

        expect(englishName).toBe(pageletT("pagelet.command.startDiscovery", "en"));
        expect(chineseName).toBe(pageletT("pagelet.command.startDiscovery", "zh"));
        expect(englishName).not.toBe("pagelet.command.startDiscovery");
    });
});
