import { useCallback, useEffect, useRef, useState } from 'react';

/* ============================================================
   Storage seam
   ------------------------------------------------------------
   Every read and write of the user's data goes through the small
   `Store` interface below. Today the only implementation is
   `useAppStore()` (local, on-device). A real backend + Google
   sign-in would be added by writing a second implementation of
   `Store` (fetch calls to a server, an auth token, sync on write)
   and swapping which hook App calls. No screen code changes.
   ============================================================ */

export type Rank = 'E' | 'D' | 'C' | 'B' | 'A' | 'S';

export type Task = {
    id: string;
    title: string;
    /** the reminder time: when the app tells him to begin. null on quests saved before the start/end split */
    startAt: number | null;
    /** the deadline: the moment the penalty is charged if the quest is still open */
    endAt: number;
    rank: Rank;
    done: boolean;
    doneAt: number;
    notified: boolean;
    /** true once the missed-quest penalty has been taken for this task */
    penalized?: boolean;
    /** set on a quest that was generated from a weekly series */
    seriesId?: string;
    /** the local date this occurrence belongs to, as YYYY-MM-DD. one-offs never have it */
    forDay?: string;
    /** true when this quest was set to also ring as a wake-up alarm at its start time */
    alarm?: boolean;
};

/**
 * A quest that repeats every week. The series itself holds no absolute time: only the weekdays it
 * runs on and the wall clock it runs at. Every day it covers, the app writes a real Task for that
 * date, so a repeated quest behaves exactly like a one-off once it exists: it can be completed for
 * that day, and it can be missed for that day.
 */
export type DayTime = {
    /** minutes from local midnight. null on a day with no start time, like a one-off */
    startMin: number | null;
    endMin: number;
};
export type Series = {
    id: string;
    title: string;
    rank: Rank;
    /** weekdays it runs on, 0 = Sunday ... 6 = Saturday */
    days: number[];
    /** the times for each weekday it runs on. each day is independent: saturday morning, monday afternoon */
    times: Record<string, DayTime>;
    /** dates (YYYY-MM-DD) he deleted one by one. they are never generated again */
    skip?: string[];
    /** every occurrence of this series rings as a wake-up alarm when it is true */
    alarm?: boolean;
    /** when he made it. nothing before this day is ever generated, so a new series owes no past */
    createdAt?: number;
};

/**
 * A wake-up alarm. Its own thing, not a quest: a wall clock, the weekdays it repeats on (or one date
 * for a one-off), how long it rings before giving up, and how long a snooze is.
 */
export type Alarm = {
    id: string;
    label: string;
    /** local wall clock */
    hour: number;
    minute: number;
    /** weekdays it repeats on, 0 = Sunday. empty means a single ring on onceDate */
    days: number[];
    /** YYYY-MM-DD, only for a one-off */
    onceDate?: string;
    enabled: boolean;
    /** minutes it rings before it stops itself */
    ringMin: number;
    snoozeMin: number;
    /** which sound rings: t1..t7 are the tones built into the app, custom is a file from the phone */
    tone: string;
};

/** quests saved by the one-time version carry a single `at`: that becomes the end, and the start stays unset */
export function migrateTask(raw: unknown): Task {
    const t = (raw || {}) as Record<string, unknown>;
    const legacyAt = typeof t.at === 'number' ? (t.at as number) : 0;
    const endAt = typeof t.endAt === 'number' ? (t.endAt as number) : legacyAt;
    const startAt = typeof t.startAt === 'number' ? (t.startAt as number) : null;
    const out: Record<string, unknown> = { ...t, startAt, endAt };
    delete out.at;
    return out as unknown as Task;
}

export type Settings = {
    lang: 'ar' | 'en';
    notify: boolean;
    sound: boolean;
    vibrate: boolean;
    /** the text shown in the red reminder window; per language, empty means none */
    penalty: { ar: string; en: string };
    /** points taken off when a quest is missed */
    /** when the app was first opened, so the day counter can never restart on an update */
    firstOpen: number;
    /** quests ever completed, so the total stays right after old occurrences are pruned */
    lifeCleared: number;
    /** the rank last announced to him, so a promotion or a demotion is shown once and not again on restart */
    lastRank?: string;
};
export type Profile = { name: string; createdAt: number };

export type AppData = { tasks: Task[]; xp: number; settings: Settings; profile: Profile | null; series: Series[]; alarms: Alarm[] };

export type Store = {
    data: AppData;
    /** true when writes really persist on this device */
    ready: boolean;
    /** storage message from the host, if any */
    message: string;
    /** every setter takes a value or an updater, so two changes in the same tick cannot clobber each other */
    setTasks(next: Task[] | ((prev: Task[]) => Task[])): void;
    setSeries(next: Series[] | ((prev: Series[]) => Series[])): void;
    setAlarms(next: Alarm[] | ((prev: Alarm[]) => Alarm[])): void;
    /**
     * The balance is kept as two totals, never as one number that a recount could rebuild: what he
     * has earned, and the total penalties have taken. A quest can be deleted, a snapshot restored or
     * the list pruned, and the penalty total never comes back down.
     */
    setEarned(next: number | ((prev: number) => number), move?: Move): void;
    setLost(next: number | ((prev: number) => number), move?: Move): void;
    setLedger(next: Ledger, move?: Move): void;
    /** the two totals the balance comes from, for code that needs the penalty side on its own */
    ledger: Ledger;
    setSettings(next: Settings | ((prev: Settings) => Settings)): void;
    setProfile(next: Profile | null | ((prev: Profile | null) => Profile | null)): void;
};

export const DEF_SET: Settings = {
    lang: 'ar',
    notify: true,
    sound: true,
    vibrate: true,
    penalty: {
        ar: '',
        en: '',
    },
    firstOpen: 0,
    lifeCleared: 0,
};

const KEY_TASKS = 'sysquest.tasks.v2';
const KEY_XP = 'sysquest.xp.v2';
const KEY_LEDGER = 'sysquest.ledger.v1';

/** one named movement of the balance. every point that moves the balance leaves one of these behind,
 *  so the app can always say what a change was made of instead of the number just drifting. */
export type Move = { at: number; kind: 'reward' | 'untick' | 'penalty' | 'restore' | 'start'; points: number; label: string };

/** earned minus lost is the balance. both are totals, so nothing recomputes them from the quest list */
export type Ledger = { earned: number; lost: number; log?: Move[] };

const LOG_MAX = 40;

function pushMove(log: Move[] | undefined, move: Move | undefined): Move[] | undefined {
    if (!move) return log;
    const next = (Array.isArray(log) ? log : []).concat([move]);
    return next.length > LOG_MAX ? next.slice(next.length - LOG_MAX) : next;
}

function readLedger(): Ledger | null {
    try {
        const raw = window.localStorage.getItem(KEY_LEDGER);
        if (!raw) return null;
        const p = JSON.parse(raw) as { earned?: unknown; lost?: unknown; log?: unknown };
        if (!p || typeof p.earned !== 'number' || typeof p.lost !== 'number') return null;
        if (!isFinite(p.earned) || !isFinite(p.lost)) return null;
        const log = Array.isArray(p.log) ? (p.log as Move[]).filter((m) => m && typeof m.at === 'number' && typeof m.points === 'number' && typeof m.kind === 'string') : [];
        return { earned: p.earned, lost: p.lost, log };
    } catch (e) { return null; }
}

function writeLedger(l: Ledger) {
    try {
        window.localStorage.setItem(KEY_LEDGER, JSON.stringify(l));
        // the single number the older builds kept stays in step, so an older copy still reads right
        window.localStorage.setItem(KEY_XP, JSON.stringify(l.earned - l.lost));
    } catch (e) { /* storage unavailable */ }
}

/** first run after this build: the one number the older builds kept becomes the earned side */
function migrateLedger(): Ledger {
    const have = readLedger();
    if (have) return have;
    let xp = 0;
    try {
        const raw = window.localStorage.getItem(KEY_XP);
        if (raw) { const n = JSON.parse(raw); if (typeof n === 'number' && isFinite(n)) xp = n; }
    } catch (e) { /* ignore */ }
    // the number an older build kept becomes the earned side, and it is written down as the first move
    return { earned: xp, lost: 0, log: xp === 0 ? [] : [{ at: Date.now(), kind: 'start', points: xp, label: '' }] };
}
const KEY_SET = 'sysquest.settings.v1';
const KEY_PROFILE = 'sysquest.profile.v1';
const KEY_SAVED_AT = 'sysquest.savedAt.v1';
const KEY_SERIES = 'sysquest.series.v1';
const KEY_ALARMS = 'sysquest.alarms.v1';

type Snapshot = { v?: number; savedAt?: number; intro?: string; seen?: boolean; tasks?: unknown; xp?: unknown; earned?: unknown; lost?: unknown; log?: unknown; settings?: unknown; profile?: unknown; series?: unknown; alarms?: unknown };
type NativeBridge = { loadState?: () => string; saveState?: (json: string) => void };

const nativeBridge = (): NativeBridge | null => {
    try {
        const b = (window as unknown as { AndroidBridge?: NativeBridge }).AndroidBridge;
        return b && typeof b.saveState === 'function' ? b : null;
    } catch (e) { return null; }
};

let readError = '';

/**
 * The WebView origin can change (a different loopback port, or a WebView store Android decided to
 * clear), and localStorage lives per origin. So the Android shell keeps a real file in the app's
 * private storage, and we restore from it here, before React reads any state, then mirror every
 * change back into it. This is the copy that cannot be lost with the origin.
 */
function hydrateFromNative() {
    const b = nativeBridge();
    if (!b || typeof b.loadState !== 'function') return;
    let raw = '';
    try { raw = b.loadState() || ''; } catch (e) { return; }
    if (!raw || raw.length < 2) return;
    let snap: Snapshot | null = null;
    try { snap = JSON.parse(raw) as Snapshot; } catch (e) { snap = null; }
    if (!snap) return;
    let localAt = 0;
    try { localAt = Number(window.localStorage.getItem(KEY_SAVED_AT) || 0) || 0; } catch (e) { localAt = 0; }
    const savedAt = typeof snap.savedAt === 'number' ? snap.savedAt : 0;
    if (savedAt && savedAt < localAt) return;
    try {
        if (snap.tasks !== undefined) window.localStorage.setItem(KEY_TASKS, JSON.stringify(snap.tasks));
        // the ledger is the balance. a snapshot that carries one wins, except that the penalty total
        // can never come back down: a copy written before a penalty was taken cannot undo it.
        const localLedger = readLedger();
        const snapEarned = typeof snap.earned === 'number' && isFinite(snap.earned) ? snap.earned : null;
        const snapLost = typeof snap.lost === 'number' && isFinite(snap.lost) ? snap.lost : null;
        if (snapEarned !== null && snapLost !== null) {
            const lost = Math.max(snapLost, localLedger ? localLedger.lost : 0);
            const snapLog = Array.isArray(snap.log) ? (snap.log as Move[]) : [];
            const localLog = localLedger && Array.isArray(localLedger.log) ? localLedger.log : [];
            writeLedger({ earned: snapEarned + (lost - snapLost), lost, log: snapLog.length >= localLog.length ? snapLog : localLog });
        } else if (!localLedger && typeof snap.xp === 'number' && isFinite(snap.xp)) {
            // a snapshot from a build without the ledger: usable only on a device that has none yet
            writeLedger({ earned: snap.xp, lost: 0 });
        } else if (snap.xp !== undefined) {
            window.localStorage.setItem(KEY_XP, JSON.stringify(snap.xp));
        }
        if (snap.settings !== undefined) window.localStorage.setItem(KEY_SET, JSON.stringify(snap.settings));
        if (snap.profile !== undefined) window.localStorage.setItem(KEY_PROFILE, JSON.stringify(snap.profile));
        if (snap.series !== undefined) window.localStorage.setItem(KEY_SERIES, JSON.stringify(snap.series));
        if (snap.alarms !== undefined) window.localStorage.setItem(KEY_ALARMS, JSON.stringify(snap.alarms));
        // any saved state at all is proof this app has been used before. Without this, an install that
        // skipped the name screen lost the only mark that kept the first-run gate away, and an update
        // (or a changed loopback port, which changes the WebView origin) dropped the user back to it.
        const tasks = Array.isArray(snap.tasks) ? snap.tasks : [];
        const named = !!(snap.profile && typeof (snap.profile as { name?: string }).name === 'string' && (snap.profile as { name?: string }).name);
        if (snap.intro === '1' || snap.seen === true || named || tasks.length > 0) {
            window.localStorage.setItem('sysquest.intro.v1', '1');
        }
        window.localStorage.setItem(KEY_SAVED_AT, String(savedAt || Date.now()));
    } catch (e) { /* storage unavailable */ }
}

let lastSnap: Snapshot | null = null;

function writeNative() {
    let intro = '0';
    try { intro = window.localStorage.getItem('sysquest.intro.v1') === '1' ? '1' : '0'; } catch (e) { /* ignore */ }
    const snap: Snapshot = { ...(lastSnap || { v: 1, savedAt: Date.now() }), intro, seen: true };
    const b = nativeBridge();
    // Never let a blank state overwrite a real one. This is what an update that started on a fresh
    // origin would otherwise do: write an empty snapshot over the file holding the user's quests.
    const blank = !(Array.isArray(snap.tasks) && snap.tasks.length) && !(snap.profile && (snap.profile as { name?: string }).name);
    if (blank && intro !== '1' && b && typeof b.loadState === 'function') {
        try {
            const raw = b.loadState() || '';
            if (raw.length > 2) {
                const prev = JSON.parse(raw) as Snapshot;
                const hasTasks = Array.isArray(prev.tasks) && prev.tasks.length > 0;
                const hasName = !!(prev.profile && (prev.profile as { name?: string }).name);
                if (hasTasks || hasName) return;
            }
        } catch (e) { /* if the old copy cannot be read, fall through and save */ }
    }
    try { window.localStorage.setItem(KEY_SAVED_AT, String(snap.savedAt || Date.now())); } catch (e) { /* ignore */ }
    if (!b || typeof b.saveState !== 'function') return;
    try { b.saveState(JSON.stringify(snap)); } catch (e) { /* ignore */ }
}

/** push the current state to the Android file right now, for changes that live outside the store */
export function mirrorNow() { writeNative(); }

hydrateFromNative();

/** On-device store. Swap this hook for a server-backed one to get real accounts. */
type Setter<T> = (v: T | ((prev: T) => T)) => void;

function useLocal<T>(key: string, initial: T, valid?: (v: unknown) => boolean): [T, Setter<T>, { ready: boolean; message: string }] {
    const [value, setValue] = useState<T>(() => {
        let raw: string | null = null;
        try { raw = window.localStorage.getItem(key); } catch (e) { return initial; }
        if (raw === null) return initial;
        let parsed: unknown;
        try {
            parsed = JSON.parse(raw) as unknown;
        } catch (e) {
            // never throw the data away on a bad read: keep the raw text so it can be recovered
            try { window.localStorage.setItem(key + '.rescue.' + Date.now(), raw); } catch (e2) { /* ignore */ }
            readError = 'تعذرت قراءة البيانات المحفوظة، وتم الاحتفاظ بنسخة منها. المهام تبدأ فارغة الآن.';
            return initial;
        }
        if (valid && !valid(parsed)) return initial;
        return parsed as T;
    });
    const [ready, setReady] = useState(false);
    useEffect(() => {
        try {
            window.localStorage.setItem('sysquest.probe', '1');
            window.localStorage.removeItem('sysquest.probe');
            setReady(true);
        } catch (e) {
            setReady(false);
        }
    }, []);
    // The setter resolves an updater against the value it already holds, so a change made in the same
    // tick as another one (a tick of the clock plus a tap, say) can never write a stale copy over it.
    const latest = useRef<T>(value);
    latest.current = value;
    const set = useCallback((next: T | ((prev: T) => T)) => {
        const prev = latest.current;
        const v = typeof next === 'function' ? (next as (p: T) => T)(prev) : next;
        latest.current = v;
        setValue(v);
        try {
            window.localStorage.setItem(key, JSON.stringify(v));
        } catch (e) { /* storage unavailable */ }
    }, [key]);
    return [value, set, { ready, message: '' }];
}

export function useAppStore(): Store {
    const [tasks, setTasks, tasksSaved] = useLocal<Task[]>(KEY_TASKS, [], Array.isArray);
    const [ledger, setLedgerRaw] = useLocal<Ledger>(KEY_LEDGER, migrateLedger(),
        (v) => !!v && typeof v === 'object' && typeof (v as Ledger).earned === 'number' && typeof (v as Ledger).lost === 'number');
    const xp = (Number(ledger.earned) || 0) - (Number(ledger.lost) || 0);
    const ledgerRef = useRef(ledger);
    ledgerRef.current = ledger;
    const setEarned = useCallback((next: number | ((prev: number) => number), move?: Move) => {
        setLedgerRaw((prev) => {
            const cur = Number(prev.earned) || 0;
            const v = typeof next === 'function' ? next(cur) : next;
            return { earned: isFinite(v) ? v : cur, lost: Number(prev.lost) || 0, log: pushMove(prev.log, move) };
        });
    }, [setLedgerRaw]);
    const setLost = useCallback((next: number | ((prev: number) => number), move?: Move) => {
        setLedgerRaw((prev) => {
            const cur = Number(prev.lost) || 0;
            const v = typeof next === 'function' ? next(cur) : next;
            // a total of what was already taken: it only ever grows, so a charged penalty stays charged
            return { earned: Number(prev.earned) || 0, lost: isFinite(v) ? Math.max(cur, v) : cur, log: pushMove(prev.log, move) };
        });
    }, [setLedgerRaw]);
    const setLedger = useCallback((next: Ledger, move?: Move) => {
        setLedgerRaw({ earned: Number(next.earned) || 0, lost: Number(next.lost) || 0, log: pushMove(next.log || ledgerRef.current.log, move) });
    }, [setLedgerRaw]);
    const [settings, setSettings, setSaved] = useLocal<Settings>(KEY_SET, DEF_SET, (v) => !!v && typeof v === 'object' && !Array.isArray(v));
    const [profile, setProfile] = useLocal<Profile | null>(KEY_PROFILE, null, (v) => !!v && typeof v === 'object');
    const [series, setSeries] = useLocal<Series[]>(KEY_SERIES, [], Array.isArray);
    const [alarms, setAlarms] = useLocal<Alarm[]>(KEY_ALARMS, [], Array.isArray);

    // mirror everything into the Android file on every change, so the state outlives the origin
    useEffect(() => {
        lastSnap = { v: 1, savedAt: Date.now(), tasks, xp, earned: ledger.earned, lost: ledger.lost, log: ledger.log, settings, profile, series, alarms };
        writeLedger(ledger);
        writeNative();
    }, [tasks, ledger, xp, settings, profile, series, alarms]);

    return {
        data: {
            tasks: Array.isArray(tasks) ? tasks.map(migrateTask) : [],
            xp: xp || 0,
            settings: settings && settings.lang ? { ...DEF_SET, ...settings } : DEF_SET,
            profile: profile || null,
            series: Array.isArray(series) ? series.filter((x) => x && Array.isArray(x.days)) : [],
            alarms: Array.isArray(alarms) ? alarms.filter((x) => x && typeof x.id === 'string') : [],
        },
        ready: !!(tasksSaved && tasksSaved.ready),
        message: readError || (tasksSaved && tasksSaved.message) || (setSaved && setSaved.message) || '',
        setTasks,
        setSeries,
        setAlarms,
        setEarned,
        setLost,
        setLedger,
        ledger,
        setSettings,
        setProfile,
    };
}

/* ---- backup: one code that carries everything ---- */

const b64 = {
    enc(s: string) {
        try { return btoa(unescape(encodeURIComponent(s))); } catch (e) { return ''; }
    },
    dec(s: string) {
        try { return decodeURIComponent(escape(atob(s))); } catch (e) { return ''; }
    },
};

export function encodeBackup(d: AppData): string {
    const payload = { v: 1, tasks: d.tasks, xp: d.xp, settings: d.settings, profile: d.profile, series: d.series, alarms: d.alarms };
    return 'SYQ1' + b64.enc(JSON.stringify(payload));
}

export function decodeBackup(text: string): AppData | null {
    const raw = (text || '').trim();
    if (!raw) return null;
    const body = raw.indexOf('SYQ1') === 0 ? raw.slice(4) : raw;
    const json = b64.dec(body);
    if (!json) return null;
    try {
        const p = JSON.parse(json);
        if (!p || !Array.isArray(p.tasks)) return null;
        const tasks: Task[] = p.tasks
            .map(migrateTask)
            .filter((t: Task) => t && typeof t.title === 'string' && typeof t.endAt === 'number' && t.endAt > 0)
            .map((t: Task) => ({ ...t, id: String(t.id || 'q' + Math.random().toString(36).slice(2, 8)) }));
        return {
            tasks,
            xp: typeof p.xp === 'number' ? p.xp : 0,
            settings: p.settings && p.settings.lang ? { ...DEF_SET, ...p.settings } : DEF_SET,
            profile: p.profile && typeof p.profile.name === 'string'
                ? { name: p.profile.name, createdAt: Number(p.profile.createdAt) || Date.now() }
                : null,
            series: Array.isArray(p.series)
                ? (p.series as Series[]).filter((x) => x && Array.isArray(x.days) && typeof x.title === 'string' && !!x.times && typeof x.times === 'object')
                : [],
            alarms: Array.isArray(p.alarms)
                ? (p.alarms as Alarm[]).filter((x) => x && typeof x.id === 'string' && typeof x.hour === 'number' && typeof x.minute === 'number')
                    .map((x) => ({ ...x, days: Array.isArray(x.days) ? x.days : [], enabled: x.enabled !== false, ringMin: Number(x.ringMin) || 5, snoozeMin: Number(x.snoozeMin) || 5 }))
                : [],
        };
    } catch (e) {
        return null;
    }
}
