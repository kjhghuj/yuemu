import { useSyncExternalStore } from "react";

const desktop = window.matchMedia("(min-width: 64rem)");

function subscribe(update: () => void) {
    desktop.addEventListener("change", update);
    return () => desktop.removeEventListener("change", update);
}

export function useCompactLayout() {
    return useSyncExternalStore(subscribe, () => !desktop.matches);
}
