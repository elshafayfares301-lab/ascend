import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAppStore, encodeBackup, decodeBackup, mirrorNow, DEF_SET, type Rank, type Task, type Settings, type Series, type DayTime, type Alarm } from './store';

type PlayerRank = Rank | 'S2' | 'S3';
type Filter = 'all' | 'up' | 'late' | 'done';
type Lang = 'ar' | 'en';
type View = 'status' | 'quests' | 'plan' | 'alarm' | 'settings';

/** what the native update checker last said. "current" is also the resting state when it is asleep */
type UpdInfo = {
    state: string;
    enabled?: boolean;
    installed?: number;
    versionCode?: number;
    notesAr?: string;
    notesEn?: string;
    size?: number;
    lastCheck?: number;
};

const RANKS: Rank[] = ['E', 'D', 'C', 'B', 'A', 'S'];
const XP_PER: Record<Rank, number> = { E: 10, D: 15, C: 20, B: 28, A: 40, S: 60 };
// the build tag comes from the asset html, which is stamped from the manifest's versionCode,
// so the tag on screen can never disagree with the installed version again
const BUILD = (typeof window !== 'undefined' && (window as unknown as { BUILD?: string }).BUILD) || 'SYQ-0';
/** what a missed quest costs: a third of what that rank pays, so a bad day cannot outweigh a good one */
const PENALTY_PER: Record<Rank, number> = { E: 3, D: 5, C: 7, B: 9, A: 13, S: 20 };
const penaltyFor = (r: Rank) => PENALTY_PER[r] || 10;

/* ---- the weekly schedule ---- */
/** the week starts on Saturday, the way it is written in Egypt */
const WEEK_START = 6;
const WD_AR = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const WD_EN = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const WD_AR_SHORT = ['ح', 'ن', 'ث', 'ر', 'خ', 'ج', 'س'];
const PLAN_MONTHS_AR = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const PLAN_MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WD_EN_SHORT = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const WEEK_ORDER = [0, 1, 2, 3, 4, 5, 6].map((i) => (WEEK_START + i) % 7);
const ymd = (d: Date) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/**
 * The real quests a weekly series owes for the dates between from and to that do not exist yet.
 * Each occurrence carries its series id and its own date, which is what makes "done for that day
 * only" and "penalised once for that day" true without any extra bookkeeping.
 */
function buildOccurrences(list: Series[], have: Set<string>, from: Date, to: Date): Task[] {
    const out: Task[] = [];
    const cursor = new Date(from.getFullYear(), from.getMonth(), from.getDate());
    while (cursor.getTime() <= to.getTime()) {
        const day = new Date(cursor);
        const key = ymd(day);
        const wd = day.getDay();
        for (let i = 0; i < list.length; i++) {
            const ser = list[i];
            if (!ser || !Array.isArray(ser.days) || ser.days.indexOf(wd) < 0) continue;
            // a day he deleted by hand is never generated again
            if (ser.skip && ser.skip.indexOf(key) >= 0) continue;
            // a series owes nothing from before the day it was made: otherwise a slot he adds for an
            // earlier weekday shows up as already missed and takes a penalty off him
            if (ser.createdAt && key < ymd(new Date(ser.createdAt))) continue;
            const id = ser.id + ':' + key;
            if (have.has(id)) continue;
            const slot: DayTime | undefined = ser.times ? ser.times[String(wd)] : undefined;
            if (!slot || typeof slot.endMin !== 'number') continue;
            const base = startOfDay(day);
            const startAt = slot.startMin === null || slot.startMin === undefined ? null : base + slot.startMin * 60000;
            let endAt = base + slot.endMin * 60000;
            // an end at or before the start means the quest runs past midnight
            if (startAt !== null && slot.endMin <= (slot.startMin as number)) endAt += 86400000;
            out.push({
                id, title: ser.title, startAt, endAt, rank: ser.rank,
                done: false, doneAt: 0, notified: false, penalized: false,
                seriesId: ser.id, forDay: key, alarm: ser.alarm === true,
            });
        }
        cursor.setDate(cursor.getDate() + 1);
    }
    return out;
}

const pad = (n: number) => (n < 10 ? '0' + n : String(n));
let CUR_LANG: 'ar' | 'en' = 'ar';
const ap = (h: number) => (h < 12 ? (CUR_LANG === 'ar' ? 'ص' : 'AM') : (CUR_LANG === 'ar' ? 'م' : 'PM'));
const h12 = (h: number) => { const x = h % 12; return x === 0 ? 12 : x; };
/** every time the app prints goes through here: 12-hour with ص/م */
const timeHM = (h: number, m: number) => h12(h) + ':' + pad(m) + ' ' + ap(h);
const timeStr = (ts: number) => { const d = new Date(ts); return timeHM(d.getHours(), d.getMinutes()); };

function dayLabel(ts: number, lang: Lang) {
    const d = new Date(ts);
    const n = new Date();
    const d0 = new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();
    const t0 = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const diff = Math.round((t0 - d0) / 86400000);
    const ar = ['اليوم', 'غدًا', 'أمس', 'بعد غد'];
    const en = ['TODAY', 'TOMORROW', 'YESTERDAY', 'IN 2 DAYS'];
    if (diff === 0) return lang === 'ar' ? ar[0] : en[0];
    if (diff === 1) return lang === 'ar' ? ar[1] : en[1];
    if (diff === -1) return lang === 'ar' ? ar[2] : en[2];
    if (diff === 2) return lang === 'ar' ? ar[3] : en[3];
    return pad(d.getDate()) + '/' + pad(d.getMonth() + 1);
}

/**
 * How long is left, in a form a person reads at a glance.
 * Whole duration, never a fragment: hours+minutes when there are hours, minutes+seconds under an
 * hour, seconds alone under a minute. An earlier version rendered only the seconds field, which is
 * what made "49, 50" appear with the hours and minutes missing.
 */
function leftLabel(ms: number, lang: Lang, coarse = false) {
    const late = ms < 0;
    const total = Math.floor(Math.abs(ms) / 1000);
    const h = Math.floor(total / 3600);
    const mi = Math.floor((total % 3600) / 60);
    const se = total % 60;
    let body: string;
    if (h > 0) body = lang === 'ar' ? h + ' س ' + mi + ' د' : h + 'h ' + mi + 'm';
    else if (mi > 0) body = coarse ? (lang === 'ar' ? mi + ' د' : mi + 'm') : (lang === 'ar' ? mi + ' د ' + se + ' ث' : mi + 'm ' + se + 's');
    else body = coarse ? (lang === 'ar' ? 'الآن' : 'now') : (lang === 'ar' ? se + ' ث' : se + 's');
    if (late) return { body, late: true };
    return { body, late: false };
}

/**
 * Which day of the journey this is. The first day counts as 1, and the number changes at local
 * midnight, not 24h after the first open. Falls back to day 1 when the stored date is missing,
 * so this counter can never read 0.
 */
function dayNumber(firstOpen: number): number {
    if (!firstOpen || !isFinite(firstOpen) || firstOpen <= 0) return 1;
    const a = new Date(firstOpen);
    const b = new Date();
    const a0 = new Date(a.getFullYear(), a.getMonth(), a.getDate()).getTime();
    const b0 = new Date(b.getFullYear(), b.getMonth(), b.getDate()).getTime();
    const n = Math.round((b0 - a0) / 86400000) + 1;
    return n < 1 ? 1 : n;
}

function isoLocal(ts: number) {
    const d = new Date(ts);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}

function defaultEnd(startIso: string) {
    const d = new Date(startIso);
    if (isNaN(d.getTime())) return startIso;
    return isoLocal(d.getTime() + 60 * 60000);
}

function defaultTime() {
    const d = new Date(Date.now() + 30 * 60000);
    d.setSeconds(0, 0);
    d.setMinutes(Math.ceil(d.getMinutes() / 5) * 5);
    return isoLocal(d.getTime());
}

/**
 * player ladder, in points. the rungs are the counts he fixed (E0 D10 C25 B50 A90 S150 S2 250 S3 400
 * cleared quests) times 15, because a quest pays 10-60 points: ten ordinary quests still land on D.
 * rank follows points in both directions, so losing points can drop the rank back down.
 * S2/S3 are the legendary tier.
 */
const LADDER: { rank: PlayerRank; at: number; legendary: boolean }[] = [
    { rank: 'E', at: 0, legendary: false },
    { rank: 'D', at: 150, legendary: false },
    { rank: 'C', at: 375, legendary: false },
    { rank: 'B', at: 750, legendary: false },
    { rank: 'A', at: 1350, legendary: false },
    { rank: 'S', at: 2250, legendary: false },
    { rank: 'S2', at: 3750, legendary: true },
    { rank: 'S3', at: 6000, legendary: true },
];

function rankOf(points: number): PlayerRank {
    let out: PlayerRank = 'E';
    for (const step of LADDER) {
        if (points >= step.at) out = step.rank;
    }
    return out;
}

function nextRank(points: number): { rank: PlayerRank; need: number } | null {
    // a balance below zero is still rank E, so the next rung is the one above E, never E itself
    const here = rankOf(points);
    for (const step of LADDER) {
        if (step.rank === here) continue;
        if (points < step.at) return { rank: step.rank, need: step.at - points };
    }
    return null;
}

function isLegendary(r: PlayerRank): boolean {
    return r === 'S2' || r === 'S3';
}

const STR = {
    ar: {
        hud: 'SYSTEM',
        status: 'الحالة',
        quests: 'المهام',
        newQuest: 'مهمة جديدة',
        notification: 'إشعار',
        settings: 'الإعدادات',
        profile: 'الحساب',
        level: 'المستوى',
        rank: 'الرتبة',
        title: 'اللقب',
        player: 'لاعب',
        exp: 'الخبرة',
        stActive: 'نشطة',
        stToday: 'اليوم',
        lateDefault: 'انتهى وقت المهمة',
        failedWord: 'فشلت',
        cdStart: 'تبدأ بعد',
        cdEnd: 'تنتهي بعد',
        lateWord: 'متأخرة',
        pickStart: 'وقت البداية',
        pickEnd: 'وقت الانتهاء',
        today: 'اليوم',
        tomorrow: 'غدًا',
        dayAfter: 'بعد غد',
        hourLab: 'الساعة',
        minLab: 'الدقيقة',
        in30: '+ 30 دقيقة',
        applyL: 'تم',
        notifOff: 'الإشعارات موقوفة لهذا التطبيق، فلن يصلك أي تنبيه حتى تفتحها.',
        openNotif: 'فتح إعدادات الإشعارات',
        schedLab: 'المنبهات المحجوزة',
        schedNone: 'لا شيء',
        stCleared: 'منجزة',
        tabAll: 'الكل',
        tabUp: 'قادمة',
        tabLate: 'متأخرة',
        tabDone: 'منجزة',
        emptyTitle: 'لا توجد مهام',
        emptyAll: 'لا توجد مهام بعد. اضغط «إضافة مهمة»، واكتب أول مهمة تريد إنجازها، وحدد وقتها.',
        emptyTab: 'لا توجد مهام في هذا القسم.',
        addQuest: 'إضافة مهمة',
        accept: 'إنهاء',
        cancel: 'إلغاء',
        clear: 'إنجاز',
        snooze: 'تأجيل 5 د',
        close: 'إغلاق',
        alarm: 'المنبه',
        alarmNew: 'منبه جديد',
        alarmEdit: 'تعديل المنبه',
        alarmLabelPh: 'اسم المنبه (اختياري)',
        alarmNext: 'المنبه القادم',
        alarmIn: 'بعد',
        alarmNone: 'لا يوجد منبه مفعّل',
        alarmEmpty: 'لا منبهات بعد',
        alarmEmptyHint: 'أضف منبه استيقاظ ليرنّ في الوقت الذي تختاره، حتى لو كان التطبيق مغلقًا.',
        alarmDaysLab: 'أيام التكرار',
        alarmOnceLab: 'مرة واحدة فقط',
        alarmOnceTag: 'مرة واحدة',
        alarmEnded: 'انتهى',
        alarmRingLab: 'مدة الرنين',
        alarmSnoozeLab: 'مدة التأجيل',
        alarmMinShort: 'د',
        toneDone: 'تم',
        timePick: 'اختر الوقت',
        timeOk: 'موافق',
        updLab: 'التحديثات',
        updNow: 'النسخة الحالية',
        updLatest: 'أنت على آخر نسخة.',
        updChecking: 'جارٍ التحقق…',
        updNew: 'نسخة جديدة',
        updNotes: 'الجديد',
        updSize: 'الحجم',
        updKB: 'ك.ب',
        updBtn: 'تحديث',
        updDl: 'جارٍ التنزيل…',
        updReady: 'تم تنزيل الملف والتحقق منه.',
        updInstall: 'تثبيت',
        updPerm: 'اسمح بتثبيت التطبيقات من Ascend مرة واحدة، ثم اضغط تثبيت.',
        updOpenSet: 'فتح الإعدادات',
        updFail: 'التنزيل لم يكتمل. سيُعاد تلقائيًا عند فتح التطبيق.',
        updErr: 'تعذّر التحقق الآن. سيُعاد تلقائيًا.',
        updCheckNow: 'تحقق الآن',
        alarmNeedDay: 'اختر يومًا واحدًا على الأقل، أو اجعله مرة واحدة.',
        alarmSaved: 'حُفظ المنبه',
        alarmGone: 'حُذف المنبه',
        alarmTest: 'اختبار المنبه',
        alarmTestHint: 'سيرن بعد دقيقة واحدة. أوقفه من الشاشة التي ستظهر.',
        alarmExactWarn: 'التنبيهات الدقيقة غير مسموحة لهذا التطبيق، وقد يتأخر المنبه. اضغط للفتح.',
        alarmFullWarn: 'شاشة المنبه الكاملة غير مسموحة، وسيظهر المنبه كإشعار فقط. اضغط للفتح.',
        alarmBattWarn: 'تحسين البطارية قد يمنع المنبه من الرنين. اضغط لاستثناء التطبيق.',
        alarmOpenSet: 'فتح',
        alarmOn: 'مفعّل',
        alarmTitle: 'المنبه',
        alarmSave: 'حفظ المنبه',
        alarmDel: 'حذف المنبه',
        alarmToneLab: 'صوت المنبه',
        alarmPreview: 'تجربة',
        alarmStopPreview: 'إيقاف',
        alarmTonePhone: 'صوت من الموبايل',
        alarmToneClear: 'إزالة',
        alarmToneDefault: 'نغمة النظام الافتراضية',
        alarmToneAdd: 'إضافة نغمة من الجهاز',
        alarmToneEmpty: 'لم تضف نغمات بعد. سيرنّ المنبه بنغمة النظام الافتراضية.',
        alarmToneMissing: 'الملف غير متاح، سيرنّ الافتراضي',
        alarmSaveFirst: 'احفظ المنبه أولًا، ثم اختر صوتًا من الموبايل.',
        alarmNoSound: 'المعاينة تعمل داخل التطبيق على الموبايل فقط.',
        alarmDndLab: 'الرنين حتى في الوضع الصامت',
        alarmDndNote: 'مغلق افتراضيًا. إذا شغّلته يرنّ المنبه حتى لو كان الهاتف صامتًا أو في وضع عدم الإزعاج.',
        alarmDndNeed: 'هذا الخيار يحتاج سماحًا خاصًا من النظام. اضغط للفتح.',
        planTitle: 'الجدول',
        planTasks: 'مهام',
        planEmpty: 'لا شيء في هذا اليوم',
        planAdd: 'إضافة وقت',
        planNew: 'وقت جديد',
        planEditT: 'تعديل الوقت',
        planMove: 'نقل إلى يوم',
        planCopy: 'نسخ إلى يوم',
        planDel: 'حذف',
        planSave: 'حفظ',
        planRepeatOn: 'يتكرر كل',
        planRepeatNote: 'سيتكرر كل أسبوع في هذا اليوم، ولكل مرة وقتها وعقوبتها.',
        planOnceNote: 'مرة واحدة فقط في هذا اليوم.',
        planNeedEnd: 'حدد وقت البداية ووقت النهاية.',
        planNeedTitle: 'اكتب اسمًا لهذا الوقت.',
        planAdded: 'أُضيف إلى الجدول',
        planMoved: 'نُقل إلى يوم آخر',
        planCopied: 'نُسخ إلى يوم آخر',
        planGone: 'حُذف من الجدول',
        planNow: 'الآن',
        planNoStart: 'بلا بداية',
        planAlarmLab: 'منبّه استيقاظ',
        planAlarmNote: 'مغلق: إشعار عادي في وقته. مفتوح: يرنّ كمنبّه استيقاظ في نفس الوقت.',
        rankUpT: 'ترقية الرتبة',
        rankDownT: 'انخفاض الرتبة',
        rankUpBody: 'ارتفع تصنيفك.',
        rankDownBody: 'انخفض تصنيفك مع النقاط التي خسرتها.',
        rankLevelNow: 'المستوى الآن',
        fTitle: 'عنوان المهمة',
        fWhen: 'وقت التنبيه',
        fStart: 'وقت البداية',
        fEnd: 'وقت الانتهاء',
        fRank: 'الرتبة',
        phTitle: 'مثال: مراجعة الفصل الثالث',
        errTitle: 'اكتب عنوان المهمة أولًا.',
        errWhen: 'اختر وقت البداية والانتهاء.',
        errEnd: 'وقت الانتهاء يجب أن يكون بعد وقت البداية.',
        endHint: 'اضغط لتحديد وقت الانتهاء',
        startsAt: 'البداية',
        alarmMsg: 'بدأ وقت المهمة',
        yes: 'حذف',
        no: 'لا',
        nameLab: 'اسمك',
        namePh: 'اكتب اسمك',
        langLab: 'اللغة',
        on: 'مفعّل',
        off: 'متوقف',
        sNotify: 'الإشعارات',
        sSound: 'الصوت',
        sVibrate: 'الاهتزاز',
        backup: 'نسخة احتياطية',
        exportT: 'رمز النسخة',
        importT: 'الاسترجاع برمز',
        copy: 'نسخ',
        copied: 'تم النسخ',
        load: 'تحميل',
        badCode: 'الرمز غير صالح.',
        loaded: 'تم تحميل المهام.',
        noteSaved: 'مهامك محفوظة على هذا الجهاز. لا توجد مزامنة بين الأجهزة بعد.',
        noteUnsaved: 'الحفظ التلقائي غير متاح الآن: المهام ستبقى في الصفحة فقط، وستضيع إذا أغلقتها.',
        noteAlarm: 'الإشعارات مسجّلة في نظام أندرويد نفسه، لذلك تعمل حتى لو كان التطبيق مغلقًا. تتوقف فقط إذا أوقفت التطبيق إجباريًا من إعدادات أندرويد.',
        welcomeA: 'اكتب اسمك، فهذا حسابك على هذا الهاتف. لا يوجد سيرفر ولا تسجيل دخول، لذلك لن تظهر مهامك على جهاز آخر.',
        start: 'ابدأ',
        appName: 'Ascend',
        errName: 'اكتب اسمك أولًا.',
        weekBtn: 'الأسبوع',
        repeatLab: 'التكرار',
        repeatOff: 'مرة واحدة',
        repeatOn: 'يتكرر كل أسبوع في الأيام المختارة',
        copyAll: 'نسخ الوقت للكل',
        repTag: 'أسبوعية',
        delTitle: 'حذف مهمة متكررة',
        thisDay: 'هذا اليوم فقط',
        wholeSeries: 'السلسلة كلها',
        seriesGone: 'أُوقفت السلسلة.',
        memberSince: 'من',
        langNote: 'تغيير اللغة فوري.',
        nextQuest: 'المهمة القادمة',
        totalCleared: 'إجمالي المنجز',
        totalXp: 'إجمالي الخبرة',
        due: 'الموعد',
        nextRank: 'الرتبة القادمة',
        legendary: 'أسطوري',
        maxRank: 'أعلى رتبة',
        questsWord: 'مهمة',
        noneYet: 'لا توجد مهام قادمة',
        penaltyLab: 'العقاب',
        penaltyPh: 'حدد أنت العقاب',
        penaltyNote: 'يظهر في نافذة الإشعار الحمراء.',
        penaltyXpLab: 'خصم العقاب',
        penaltyXpHint: 'نقاط تُخصم منك إن فات موعد المهمة دون إنجازها.',
        penaltyCostNote: 'العقاب ثلث مكافأة الرتبة: E 3 · D 5 · C 7 · B 9 · A 13 · S 20 نقطة. كلما ارتفعت رتبة المهمة، كبرت مكافأتها وكبر عقابها معها.',
        penaltyRule: 'كلما كانت المهمة أصعب، كان خصم تفويتها أكبر.',
        penaltyLive: 'إن فات موعدها ستخسر',
        pointsWord: 'نقطة',
        penaltyTaken: 'خُصم منك',
        movesTitle: 'آخر حركات النقاط',
        movesEmpty: 'لا حركة بعد.',
        mvReward: 'مكافأة',
        mvUntick: 'إلغاء إنجاز',
        mvPenalty: 'خصم',
        mvRestore: 'استرجاع',
        mvStart: 'الرصيد السابق',
        noName: 'بدون اسم',
        testRemindLab: 'اختبار الإشعار',
        testRemindBtn: 'إشعار بعد دقيقتين',
        testRemindHint: 'تم التسجيل. أغلق التطبيق من قائمة التطبيقات الأخيرة وانتظر؛ إذا وصلك الإشعار فهو يعمل.',
        testRemindLeft: 'متبقٍ',
        stopTest: 'إيقاف',
        testStopped: 'أُوقف الاختبار',
        buildLab: 'الإصدار',
    },
    en: {
        hud: 'SYSTEM',
        status: 'STATUS',
        quests: 'QUESTS',
        newQuest: 'NEW QUEST',
        notification: 'NOTIFICATION',
        settings: 'SETTINGS',
        profile: 'ACCOUNT',
        level: 'LEVEL',
        rank: 'RANK',
        title: 'TITLE',
        player: 'PLAYER',
        exp: 'EXP',
        stActive: 'ACTIVE',
        stToday: 'TODAY',
        lateDefault: 'Deadline passed',
        failedWord: 'FAILED',
        cdStart: 'starts in',
        cdEnd: 'ends in',
        lateWord: 'LATE',
        pickStart: 'Start time',
        pickEnd: 'End time',
        today: 'Today',
        tomorrow: 'Tomorrow',
        dayAfter: 'In 2 days',
        hourLab: 'Hour',
        minLab: 'Minute',
        in30: '+ 30 min',
        applyL: 'Done',
        notifOff: 'Notifications are turned off for this app, so no reminder can reach you until you turn them on.',
        openNotif: 'Open notification settings',
        schedLab: 'Reminders armed',
        schedNone: 'none',
        stCleared: 'CLEARED',
        tabAll: 'ALL',
        tabUp: 'UPCOMING',
        tabLate: 'OVERDUE',
        tabDone: 'CLEARED',
        emptyTitle: 'NO QUESTS YET',
        emptyAll: 'Nothing here yet. Tap New quest, write the first thing you want to do, and set its time.',
        emptyTab: 'No quests in this tab.',
        addQuest: 'NEW QUEST',
        accept: 'Finish',
        cancel: 'CANCEL',
        clear: 'CLEAR',
        snooze: 'SNOOZE 5M',
        close: 'CLOSE',
        alarm: 'ALARM',
        alarmNew: 'New alarm',
        alarmEdit: 'Edit alarm',
        alarmLabelPh: 'Alarm name (optional)',
        alarmNext: 'Next alarm',
        alarmIn: 'in',
        alarmNone: 'No alarm is on',
        alarmEmpty: 'No alarms yet',
        alarmEmptyHint: 'Add a wake-up alarm and it rings at the time you choose, even with the app closed.',
        alarmDaysLab: 'Repeat on',
        alarmOnceLab: 'Only once',
        alarmOnceTag: 'Once',
        alarmEnded: 'ended',
        alarmRingLab: 'Rings for',
        alarmSnoozeLab: 'Snooze',
        alarmMinShort: 'm',
        toneDone: 'Done',
        timePick: 'Set the time',
        timeOk: 'Confirm',
        updLab: 'Updates',
        updNow: 'Current version',
        updLatest: 'You are on the latest version.',
        updChecking: 'Checking…',
        updNew: 'New version',
        updNotes: 'What is new',
        updSize: 'Size',
        updKB: 'KB',
        updBtn: 'Update',
        updDl: 'Downloading…',
        updReady: 'The file was downloaded and verified.',
        updInstall: 'Install',
        updPerm: 'Allow Ascend to install apps once, then tap install.',
        updOpenSet: 'Open settings',
        updFail: 'The download did not finish. It will retry when the app opens.',
        updErr: 'Could not check now. It will retry on its own.',
        updCheckNow: 'Check now',
        alarmNeedDay: 'Pick at least one day, or make it a one-off.',
        alarmSaved: 'Alarm saved',
        alarmGone: 'Alarm deleted',
        alarmTest: 'Test the alarm',
        alarmTestHint: 'It will ring in one minute. Stop it from the screen that comes up.',
        alarmExactWarn: 'Exact alarms are not allowed for this app, so the alarm can be late. Tap to open.',
        alarmFullWarn: 'The full-screen alarm is not allowed, so it shows as a notification only. Tap to open.',
        alarmBattWarn: 'Battery optimisation can stop the alarm. Tap to exempt the app.',
        alarmOpenSet: 'Open',
        alarmOn: 'ON',
        alarmTitle: 'Alarm',
        alarmSave: 'Save alarm',
        alarmDel: 'Delete alarm',
        alarmToneLab: 'Alarm tone',
        alarmPreview: 'Preview',
        alarmStopPreview: 'Stop',
        alarmTonePhone: 'A sound from the phone',
        alarmToneClear: 'Remove',
        alarmToneDefault: 'Phone default tone',
        alarmToneAdd: 'Add a tone from the phone',
        alarmToneEmpty: 'No tones added yet. Alarms ring the phone default tone.',
        alarmToneMissing: 'file unavailable, default will ring',
        alarmSaveFirst: 'Save the alarm first, then pick a sound from the phone.',
        alarmNoSound: 'Preview plays inside the app on the phone only.',
        alarmDndLab: 'Ring even in silent mode',
        alarmDndNote: 'Off by default. If you turn it on, the alarm rings even when the phone is silent or in Do Not Disturb.',
        alarmDndNeed: 'This needs a special system permission. Tap to open.',
        planTitle: 'Schedule',
        planTasks: 'quests',
        planEmpty: 'Nothing on this day',
        planAdd: 'Add a time',
        planNew: 'New time',
        planEditT: 'Edit the time',
        planMove: 'Move to a day',
        planCopy: 'Copy to a day',
        planDel: 'Delete',
        planSave: 'Save',
        planRepeatOn: 'Every',
        planRepeatNote: 'It repeats every week on this day, and each time keeps its own deadline and penalty.',
        planOnceNote: 'Once only, on this day.',
        planNeedEnd: 'Set a start time and an end time.',
        planNeedTitle: 'Give this time a name.',
        planAdded: 'Added to the schedule',
        planMoved: 'Moved to another day',
        planCopied: 'Copied to another day',
        planGone: 'Removed from the schedule',
        planNow: 'now',
        planNoStart: 'no start',
        planAlarmLab: 'Wake-up alarm',
        planAlarmNote: 'Off: an ordinary notification at its time. On: it rings as a wake-up alarm at the same moment.',
        rankUpT: 'RANK UP',
        rankDownT: 'RANK DOWN',
        rankUpBody: 'Your rank went up.',
        rankDownBody: 'Your rank fell with the points you lost.',
        rankLevelNow: 'LEVEL NOW',
        fTitle: 'TITLE',
        fWhen: 'DEADLINE',
        fStart: 'START TIME',
        fEnd: 'END TIME',
        fRank: 'RANK',
        phTitle: 'e.g. Review chapter three',
        errTitle: 'Write a title first.',
        errWhen: 'Pick a start and an end time.',
        errEnd: 'The end time must be after the start time.',
        endHint: 'tap to set the end time',
        startsAt: 'starts',
        alarmMsg: 'QUEST STARTED',
        yes: 'DELETE',
        no: 'NO',
        nameLab: 'HUNTER NAME',
        namePh: 'Your name',
        langLab: 'LANGUAGE',
        on: 'ON',
        off: 'OFF',
        sNotify: 'REMINDERS',
        sSound: 'SOUND',
        sVibrate: 'VIBRATION',
        backup: 'BACKUP',
        exportT: 'BACKUP CODE',
        importT: 'RESTORE CODE',
        copy: 'COPY',
        copied: 'COPIED',
        load: 'LOAD',
        badCode: 'That code is not readable.',
        loaded: 'Quests loaded.',
        noteSaved: 'Your quests are saved on this device. No sync between devices yet.',
        noteUnsaved: 'Saving is off right now: quests stay in this page only and disappear when you close it.',
        noteAlarm: 'Reminders are scheduled with Android itself, so they fire even when the app is closed. They stop only if you force stop the app from Android settings.',
        welcomeA: 'Type your name. This account lives on this phone only. There is no server and no sign-in, so your quests will not show up on another device.',
        start: 'START',
        appName: 'Ascend',
        errName: 'Type your name first.',
        weekBtn: 'WEEK',
        repeatLab: 'REPEAT',
        repeatOff: 'one time',
        repeatOn: 'repeats every week on the chosen days',
        copyAll: 'copy the time to all',
        repTag: 'weekly',
        delTitle: 'Delete a repeating quest',
        thisDay: 'This day only',
        wholeSeries: 'The whole series',
        seriesGone: 'Series stopped.',
        memberSince: 'since',
        langNote: 'The language changes right away.',
        nextQuest: 'NEXT QUEST',
        totalCleared: 'TOTAL CLEARED',
        totalXp: 'TOTAL EXP',
        due: 'DUE',
        nextRank: 'NEXT RANK',
        legendary: 'LEGENDARY',
        maxRank: 'MAX RANK',
        questsWord: 'quests',
        noneYet: 'Nothing upcoming',
        penaltyLab: 'PENALTY',
        penaltyPh: 'Set the penalty yourself',
        penaltyNote: 'Shown in the red reminder window.',
        penaltyXpLab: 'PENALTY COST',
        penaltyXpHint: 'Points taken off when a quest is missed.',
        penaltyCostNote: 'The penalty is a third of what that rank pays: E 3 · D 5 · C 7 · B 9 · A 13 · S 20. Raise a quest rank and both its reward and its cost go up.',
        penaltyRule: 'The harder the quest, the more missing it costs you.',
        penaltyLive: 'If you miss it you lose',
        pointsWord: 'PTS',
        penaltyTaken: 'Points lost:',
        movesTitle: 'RECENT POINT MOVES',
        movesEmpty: 'Nothing yet.',
        mvReward: 'Reward',
        mvUntick: 'Un-ticked',
        mvPenalty: 'Penalty',
        mvRestore: 'Restored',
        mvStart: 'Carried over',
        noName: 'no name',
        testRemindLab: 'TEST REMINDER',
        testRemindBtn: 'Remind me in 2 min',
        testRemindHint: 'Scheduled. Swipe the app away from recents and wait. If it arrives, reminders work.',
        testRemindLeft: 'left',
        stopTest: 'STOP',
        testStopped: 'Test stopped',
        buildLab: 'BUILD',
    },
};

export function App() {
    const store = useAppStore();
    const { tasks, xp, settings, profile, series } = store.data;
    const setTasks = store.setTasks;
    const setSeries = store.setSeries;
    const setAlarms = store.setAlarms;
    const setEarned = store.setEarned;
    const setLost = store.setLost;
    const setLedger = store.setLedger;
    const setSettings = store.setSettings;
    const setProfile = store.setProfile;
    const tasksSaved = { ready: store.ready, message: store.message };

    const [view, setView] = useState<View>('status');
    const [filter, setFilter] = useState<Filter>('all');
    const [form, setForm] = useState(false);
    const [title, setTitle] = useState('');
    const [startWhen, setStartWhen] = useState(defaultTime());
    // the end time starts empty on purpose: picking a start must never fill it in for him
    const [endWhen, setEndWhen] = useState('');
    const [rank, setRank] = useState<Rank>('C');
    const [error, setError] = useState('');
    const [errField, setErrField] = useState<'title' | 'start' | 'end' | 'days' | ''>('');
    const [confirmId, setConfirmId] = useState<string | null>(null);
    const [weekMode, setWeekMode] = useState(false);
    const [repeat, setRepeat] = useState<Record<number, { s: string; e: string }>>({});
    const [delAsk, setDelAsk] = useState<Task | null>(null);
    /** a rank that just changed, shown once as a window of its own */
    const [rankWin, setRankWin] = useState<{ from: PlayerRank; to: PlayerRank; up: boolean } | null>(null);
    const [alarmId, setAlarmId] = useState<string | null>(null);
    const [now, setNow] = useState(Date.now());
    const [testAt, setTestAt] = useState(0);
    /** what Android says about the test reminder: none, pending, or ringing */
    const [testNative, setTestNative] = useState('none');
    const [notifState, setNotifState] = useState('');
    /** the updates block: what the native checker last said, and the percentage while it downloads */
    const [upd, setUpd] = useState<UpdInfo | null>(null);
    const [updPct, setUpdPct] = useState(-1);
    const [schedInfo, setSchedInfo] = useState('');
    const [nameDraft, setNameDraft] = useState('');
    const nameRef = useRef<HTMLInputElement | null>(null);
    const [seenIntro, setSeenIntro] = useState<boolean>(() => {
        try { if (window.localStorage.getItem('sysquest.intro.v1') === '1') return true; } catch (e) { /* ignore */ }
        // a named hunter has already been through the name screen, whatever happened to the origin
        const p = store.data.profile;
        if (p && typeof p.name === 'string' && p.name.length > 0) return true;
        // so has anyone who ever saved a quest, even if they skipped the name screen
        return Array.isArray(store.data.tasks) && store.data.tasks.length > 0;
    });
    const [code, setCode] = useState('');
    const [codeOpen, setCodeOpen] = useState(false);
    const [toast, setToast] = useState('');
    const audioRef = useRef<AudioContext | null>(null);

    const sRaw = settings || DEF_SET;
    const s: Settings = { ...DEF_SET, ...sRaw, penalty: { ...DEF_SET.penalty, ...(sRaw.penalty || {}) } };
    // the wording that used to be prefilled is gone: an empty field with a prompt is his to fill
    if (s.penalty.ar === 'المهمة التي لن تُنجز في وقتها، يُحسب عقابها عليك.') s.penalty = { ...s.penalty, ar: '' };
    if (s.penalty.en === 'A quest left unfinished is charged as a penalty.') s.penalty = { ...s.penalty, en: '' };
    const lang: Lang = s.lang === 'en' ? 'en' : 'ar';
    const L = STR[lang];
    CUR_LANG = lang;
    const pen = (s.penalty[lang] || '').trim();

    const setS = (patch: Partial<Settings>) => setSettings({ ...s, ...patch });

    const audio = useCallback(() => {
        try {
            if (!audioRef.current) {
                const C = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
                if (C) audioRef.current = new C();
            }
            if (audioRef.current && audioRef.current.state === 'suspended') void audioRef.current.resume();
        } catch (e) { /* no audio */ }
        return audioRef.current;
    }, []);

    const chime = useCallback(() => {
        const a = audio();
        if (!a) return;
        const t0 = a.currentTime;
        [0, 0.18, 0.36].forEach((off, i) => {
            const o = a.createOscillator();
            const g = a.createGain();
            o.type = 'triangle';
            o.frequency.setValueAtTime(660 + i * 220, t0 + off);
            o.frequency.exponentialRampToValueAtTime(1180 + i * 260, t0 + off + 0.13);
            g.gain.setValueAtTime(0.0001, t0 + off);
            g.gain.exponentialRampToValueAtTime(0.15, t0 + off + 0.02);
            g.gain.exponentialRampToValueAtTime(0.0001, t0 + off + 0.2);
            o.connect(g); g.connect(a.destination);
            o.start(t0 + off); o.stop(t0 + off + 0.24);
        });
    }, [audio]);

    const buzz = useCallback(() => {
        try { if (navigator.vibrate) navigator.vibrate([280, 110, 280, 110, 520]); } catch (e) { /* ignore */ }
    }, []);

    const flash = (m: string) => { setToast(m); window.setTimeout(() => setToast(''), 2200); };

    /** ids whose red window was opened in this session: a miss is only charged once the window is gone */
    const alarmedNow = useRef<Set<string>>(new Set());
    const penalizedNow = useRef<Set<string>>(new Set());
    /** the moment of the last accepted completion tap: a phone can fire one tap twice, and once the
     *  first one moves the row away the second lands on whatever slid up into its place */
    const lastTapAt = useRef(0);

    const chargePenalty = (id: string) => {
        if (penalizedNow.current.has(id)) return;
        const t = tasks.find(x => x.id === id);
        if (!t || t.done || t.penalized) return;
        penalizedNow.current.add(id);
        const cost = penaltyFor(t.rank);
        setTasks(prev => prev.map(x => (x.id === id ? { ...x, penalized: true, notified: true } : x)));
        setLost(prev => prev + cost, { at: Date.now(), kind: 'penalty', points: -cost, label: t.title });
        flash(L.penaltyTaken + ' ' + cost + ' ' + L.pointsWord);
    };

    // One clock, recomputed from Date.now() on every tick and again the moment the app comes back.
    // A paused WebView or a throttled timer must never leave a frozen time on screen.
    useEffect(() => {
        let alive = true;
        let timer: number | undefined;
        const tick = () => {
            if (!alive) return;
            // one timer for the whole app, and it stops doing work while the app is not visible
            if (!document.hidden) setNow(Date.now());
            timer = window.setTimeout(tick, 1000);
        };
        const wake = () => {
            if (!alive) return;
            if (timer) window.clearTimeout(timer);
            setNow(Date.now());
            timer = window.setTimeout(tick, 1000);
        };
        wake();
        document.addEventListener('visibilitychange', wake);
        window.addEventListener('focus', wake);
        window.addEventListener('pageshow', wake);
        window.addEventListener('sysresume', wake);
        return () => {
            alive = false;
            if (timer) window.clearTimeout(timer);
            document.removeEventListener('visibilitychange', wake);
            window.removeEventListener('focus', wake);
            window.removeEventListener('pageshow', wake);
            window.removeEventListener('sysresume', wake);
        };
    }, []);

    // Hand every pending reminder to the Android shell (AlarmManager). A quest with no start time
    // still gets one, at its deadline: an earlier version skipped those, so any quest without a
    // start time had no notification at all. Re-pushed whenever the app comes back, because an
    // update or a reboot can drop every alarm the OS was holding.
    useEffect(() => {
        const b = (window as unknown as { AndroidBridge?: { sync?: (json: string) => void; requestNotifications?: () => void; notificationState?: () => string; scheduledInfo?: () => string } }).AndroidBridge;
        if (!b || typeof b.sync !== 'function') return;
        const push = () => {
            try {
                const pending = tasks.filter(t => !t.done).map(t => ({ id: t.id, title: t.title, at: t.startAt !== null ? t.startAt : t.endAt }));
                b.sync!(JSON.stringify(pending));
                if (typeof b.requestNotifications === 'function') b.requestNotifications();
                if (typeof b.notificationState === 'function') setNotifState(b.notificationState() || '');
                if (typeof b.scheduledInfo === 'function') {
                    const raw = (b.scheduledInfo() || '0|0').split('|');
                    const n = Number(raw[0]) || 0;
                    const nx = Number(raw[1]) || 0;
                    setSchedInfo(n > 0 && nx > 0 ? n + ' · ' + timeStr(nx) : '0');
                }
            } catch (e) { /* not running inside the Android shell */ }
        };
        push();
        const onWake = () => { if (document.visibilityState !== 'hidden') push(); };
        document.addEventListener('visibilitychange', onWake);
        window.addEventListener('sysresume', onWake);
        window.addEventListener('focus', onWake);
        return () => {
            document.removeEventListener('visibilitychange', onWake);
            window.removeEventListener('sysresume', onWake);
            window.removeEventListener('focus', onWake);
        };
    }, [tasks]);

    // the first open is recorded once and kept with the rest of the state, so an update
    // over the old app never restarts the day count
    useEffect(() => {
        if (!s.firstOpen || !isFinite(s.firstOpen) || s.firstOpen <= 0) setS({ firstOpen: Date.now() });
    }, []);

    useEffect(() => {
        if (alarmId) return;
        const due = tasks.find(t => !t.done && !t.notified && t.startAt !== null && t.startAt <= now && now < t.endAt);
        if (!due) return;
        alarmedNow.current.add(due.id);
        setTasks(prev => prev.map(t => (t.id === due.id ? { ...t, notified: true } : t)));
        if (s.notify) {
            setAlarmId(due.id);
            setView('quests');
            setForm(false);
            if (s.sound) chime();
            if (s.vibrate) buzz();
        }
    }, [now, tasks, alarmId, setTasks, chime, buzz, s.notify, s.sound, s.vibrate]);

    // if the deadline passes while the start window is open, close it: the sweep below charges instead
    useEffect(() => {
        if (!alarmId) return;
        const t = tasks.find(x => x.id === alarmId);
        if (!t || t.endAt <= now) setAlarmId(null);
    }, [alarmId, tasks, now]);

    // The sweep charges a miss once. Both it and a tap on the row go through the same guard, so a quest
    // that is completed late is charged exactly once and never charged again, and an update written here
    // can never overwrite a completion that landed in the same tick.
    useEffect(() => {
        const missed = tasks.filter(t => !t.done && !t.penalized && !penalizedNow.current.has(t.id) && t.endAt <= now);
        if (!missed.length) return;
        const cost = missed.reduce((sum, t) => sum + penaltyFor(t.rank), 0);
        const ids = missed.map(t => t.id);
        ids.forEach(id => penalizedNow.current.add(id));
        setTasks(prev => prev.map(t => (ids.indexOf(t.id) >= 0 && !t.done ? { ...t, penalized: true } : t)));
        setLost(prev => prev + cost, { at: now, kind: 'penalty', points: -cost, label: missed.map(t => t.title).slice(0, 3).join(' · ') });
        flash(L.penaltyTaken + ' ' + cost + ' ' + L.pointsWord);
    }, [now, tasks, xp, setTasks, setLost]);

    /* ---------- the weekly engine ---------- */
    const todayKey = ymd(new Date(now));
    useEffect(() => {
        const from = new Date();
        from.setDate(from.getDate() - 7);
        const to = new Date();
        to.setDate(to.getDate() + 14);
        // old occurrences are dropped so the saved state cannot grow for ever
        const cut = new Date();
        cut.setDate(cut.getDate() - 45);
        const cutKey = ymd(cut);
        // built from the tasks the store holds right now, never from a copy captured earlier: writing
        // such a copy back would wipe the penalty flag a missed quest had just been given, and the same
        // quest would be charged again on the next tick
        setTasks((prev) => {
            const have = new Set(prev.map((t) => t.id));
            const add = buildOccurrences(series, have, from, to);
            const keep = prev.filter((t) => !(t.seriesId && t.forDay && t.forDay < cutKey));
            if (!add.length && keep.length === prev.length) return prev;
            return keep.concat(add);
        });
    }, [series, todayKey, setTasks]);

    // the rank is worked out from the points, so it falls as well as rises. a change is announced once
    // and remembered, so a restart does not replay it and an old install does not fake a promotion.
    useEffect(() => {
        const cur = rankOf(xp);
        const prev = s.lastRank;
        if (!prev) { setSettings((p) => ({ ...p, lastRank: cur })); return; }
        if (prev === cur) return;
        const up = LADDER.findIndex((x) => x.rank === cur) > LADDER.findIndex((x) => x.rank === prev);
        setRankWin({ from: prev as PlayerRank, to: cur, up });
        setSettings((p) => ({ ...p, lastRank: cur }));
    }, [xp, s.lastRank, setSettings]);

    // one-time: the running total starts from what is already completed, so the stat stays honest
    const lifeInit = useRef(false);
    useEffect(() => {
        if (lifeInit.current) return;
        lifeInit.current = true;
        if (!s.lifeCleared && tasks.filter((t) => t.done).length) {
            setSettings({ ...s, lifeCleared: tasks.filter((t) => t.done).length });
        }
    }, [s, tasks, setSettings]);

    const moves = useMemo(() => (store.ledger.log || []).slice(-4).reverse(), [store.ledger.log]);
    const active = useMemo(() => tasks.filter(t => !t.done).sort((a, b) => a.endAt - b.endAt), [tasks]);
    const cleared = useMemo(() => tasks.filter(t => t.done).sort((a, b) => b.doneAt - a.doneAt), [tasks]);
    const dayNo = dayNumber(s.firstOpen);
    // the balance can go below zero. the level never drops under 1, and the ring never shows progress
    // that is not there: a negative balance read as a positive slice of the ring (minus nine showed as
    // 91/100, a nearly full bar) and looked like points coming back. below zero the ring is simply empty.
    const level = Math.max(1, Math.floor(Math.max(0, xp) / 100) + 1);
    const pct = xp <= 0 ? 0 : Math.min(100, xp % 100);
    const today = useMemo(() => {
        const a = new Date(); a.setHours(0, 0, 0, 0);
        const b = new Date(); b.setHours(23, 59, 59, 999);
        return active.filter(t => t.endAt >= a.getTime() && t.endAt <= b.getTime()).length;
    }, [active]);

    const weekDays = useMemo(() => {
        const base = new Date(now);
        const back = (base.getDay() - WEEK_START + 7) % 7;
        const start = new Date(base.getFullYear(), base.getMonth(), base.getDate() - back);
        const todayK = ymd(base);
        return WEEK_ORDER.map((wd, i) => {
            const d = new Date(start);
            d.setDate(d.getDate() + i);
            const key = ymd(d);
            const items = tasks
                .filter((t) => (t.forDay ? t.forDay === key : ymd(new Date(t.endAt)) === key))
                .sort((a, b) => a.endAt - b.endAt);
            return { wd, key, date: d, isToday: key === todayK, items };
        });
    }, [tasks, now]);

    const rows = useMemo(() => {
        if (filter === 'up') return active.filter(t => t.endAt > now);
        if (filter === 'late') return active.filter(t => t.endAt <= now);
        if (filter === 'done') return cleared;
        return active.concat(cleared);
    }, [filter, active, cleared, now]);

    const openForm = () => {
        audio();
        const start = defaultTime();
        setForm(true); setError(''); setErrField(''); setStartWhen(start); setEndWhen(''); setRank('C'); setTitle(''); setRepeat({});
        setView('quests');
    };

    const startTs = startWhen ? new Date(startWhen).getTime() : NaN;
    const endTs = endWhen ? new Date(endWhen).getTime() : NaN;
    const endBad = !!endWhen && !isNaN(endTs) && !isNaN(startTs) && endTs <= startTs;

    /* The time field keeps the System frame, but the clock behind it is the phone's own:
       one tap opens it, and the time is set in two taps instead of the old stepper. */
    const timeField = (opts: { hhmm: string; label?: string; day?: string; onTime: (t: string) => void; icon: string; hint?: string; empty?: boolean; bad?: boolean; small?: boolean }) => (
        <div className={'sys-dtbtnwrap' + (opts.small ? ' sys-dtbtnwrap-sm' : '')}>
            <button type="button" className={'sys-dtbtn' + (opts.small ? ' sys-dtbtn-sm' : '') + (opts.empty ? ' empty' : '') + (opts.bad ? ' bad' : '')}
                onClick={() => {
                    const q = (opts.hhmm || '07:00').split(':');
                    setWheel({ h: Number(q[0]) || 0, m: Number(q[1]) || 0, onTime: opts.onTime });
                }}>
                {opts.hhmm
                    ? <><b dir="ltr">{opts.label || timeHM(Number(opts.hhmm.split(':')[0]) || 0, Number(opts.hhmm.split(':')[1]) || 0)}</b>{opts.small || !opts.day ? null : <span>{opts.day}</span>}</>
                    : <b className="sys-dthint">{opts.hint || '--:--'}</b>}
                <i className="sys-dticon">{opts.icon}</i>
            </button>
        </div>
    );

    /** the wheels land on the nearest number when he lets go */
    const wheelScroll = (which: 'a' | 'h' | 'm') => {
        const el = which === 'a' ? wheelA.current : which === 'h' ? wheelH.current : wheelM.current;
        if (!el) return;
        const max = which === 'h' ? 11 : which === 'a' ? 1 : 59;
        const idx = Math.max(0, Math.min(max, Math.round(el.scrollTop / WHEEL_ITEM)));
        setWheel((w) => {
            if (!w) return w;
            const pm = w.h >= 12;
            if (which === 'a') return { ...w, h: (w.h % 12) + (idx === 1 ? 12 : 0) };
            if (which === 'h') return { ...w, h: ((idx + 1) % 12) + (pm ? 12 : 0) };
            return { ...w, m: idx };
        });
    };

    const setOneTime = (which: 'start' | 'end', hhmm: string) => {
        const src = which === 'start' ? startWhen : endWhen;
        const base = src ? new Date(src) : new Date();
        const parts = hhmm.split(':');
        base.setHours(Number(parts[0]) || 0, Number(parts[1]) || 0, 0, 0);
        const v = isoLocal(base.getTime());
        if (which === 'start') setStartWhen(v); else setEndWhen(v);
        setError(''); setErrField('');
    };

    const setRepeatTime = (wd: number, which: 'start' | 'end', hhmm: string) => {
        const row = repeat[wd];
        if (!row) return;
        const base = new Date(which === 'start' ? row.s : row.e);
        const parts = hhmm.split(':');
        base.setHours(Number(parts[0]) || 0, Number(parts[1]) || 0, 0, 0);
        const v = isoLocal(base.getTime());
        setRepeat((r) => (r[wd] ? { ...r, [wd]: which === 'start' ? { ...r[wd], s: v } : { ...r[wd], e: v } } : r));
        setError(''); setErrField('');
    };

    /** the day a one-off lands on, one tap: today, tomorrow, the day after */
    const shiftOneDay = (which: 'start' | 'end', k: number) => {
        const src = which === 'start' ? startWhen : endWhen;
        if (!src) return;
        const cur = new Date(src);
        const d = new Date();
        d.setDate(d.getDate() + k);
        d.setHours(cur.getHours(), cur.getMinutes(), 0, 0);
        const v = isoLocal(d.getTime());
        if (which === 'start') setStartWhen(v); else setEndWhen(v);
        setError(''); setErrField('');
    };


    const toggleDay = (wd: number) => { setError(''); setErrField(''); setRepeat((r) => {
        if (r[wd]) {
            const next = { ...r };
            delete next[wd];
            return next;
        }
        const base = startWhen || defaultTime();
        const end = endWhen || defaultEnd(base);
        return { ...r, [wd]: { s: base, e: end } };
    }); };
    const copyTimesToAll = () => setRepeat((r) => {
        const first = WEEK_ORDER.filter((wd) => r[wd])[0];
        if (first === undefined) return r;
        const t = r[first];
        const next: Record<number, { s: string; e: string }> = {};
        Object.keys(r).forEach((k) => { next[Number(k)] = { ...t }; });
        return next;
    });
    const addTask = () => {
        const clean = title.trim();
        if (!clean) { setError(L.errTitle); setErrField('title'); return; }
        const startAt = startWhen ? new Date(startWhen).getTime() : NaN;
        const endAt = endWhen ? new Date(endWhen).getTime() : NaN;
        if (!startWhen || isNaN(startAt)) { setError(L.errWhen); setErrField('start'); return; }
        if (!endWhen || isNaN(endAt)) { setError(L.errWhen); setErrField('end'); return; }
        const repDays = WEEK_ORDER.filter((wd) => !!repeat[wd]);
        if (endAt <= startAt && !repDays.length) { setError(L.errEnd); setErrField('end'); return; }
        if (repDays.length) {
            // a weekly series: each chosen day carries its own wall clock, the date part is ignored
            const times: Record<string, DayTime> = {};
            for (let i = 0; i < repDays.length; i++) {
                const wd = repDays[i];
                const row = repeat[wd];
                const sd = row ? new Date(row.s) : null;
                const ed = row ? new Date(row.e) : null;
                if (!sd || !ed || isNaN(sd.getTime()) || isNaN(ed.getTime())) {
                    setError(L.errWhen); setErrField('days'); return;
                }
                times[String(wd)] = { startMin: sd.getHours() * 60 + sd.getMinutes(), endMin: ed.getHours() * 60 + ed.getMinutes() };
            }
            const ser: Series = {
                id: 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
                title: clean,
                rank,
                days: repDays.slice().sort(),
                times,
                skip: [],
                createdAt: Date.now(),
            };
            // a series he is creating now owes nothing from before today: a past weekday would
            // otherwise appear as a missed occurrence and charge him a penalty for a slot he just made
            const from = new Date();
            from.setHours(0, 0, 0, 0);
            const to = new Date();
            to.setDate(to.getDate() + 14);
            const fresh = buildOccurrences([ser], new Set(tasks.map((t) => t.id)), from, to);
            setSeries(prev => prev.concat([ser]));
            setTasks(prev => prev.concat(fresh));
            setForm(false); setTitle(''); setError(''); setFilter('all'); setRepeat({});
            if (s.sound) chime();
            return;
        }
        const task: Task = {
            id: 'q' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
            title: clean, startAt, endAt, rank, done: false, doneAt: 0, notified: false, penalized: false,
        };
        setTasks(prev => prev.concat([task]));
        setForm(false); setTitle(''); setError(''); setFilter('all');
        if (s.sound) chime();
    };

    const complete = (id: string) => {
        const t = tasks.find(x => x.id === id);
        if (!t) return;
        const stamp = Date.now();
        // one tap can arrive twice, and the second one would either undo the first or close the quest
        // that moved up under his finger. a short guard stops both.
        if (stamp - lastTapAt.current < 700) return;
        lastTapAt.current = stamp;
        // a quest whose deadline has gone by is a failure, and a failure stays one: it keeps its
        // penalty, its red line and its place under متأخرة. it is not something to tick off.
        if (t.endAt <= stamp) return;
        // tapping again undoes it, and takes the reward back with it
        if (t.done) {
            setTasks(prev => prev.map(x => (x.id === id ? { ...x, done: false, doneAt: 0 } : x)));
            setEarned(prev => prev - (XP_PER[t.rank] || 10), { at: Date.now(), kind: 'untick', points: -(XP_PER[t.rank] || 10), label: t.title });
            setS({ lifeCleared: Math.max(0, (s.lifeCleared || 0) - 1) });
            return;
        }
        setTasks(prev => prev.map(x => (x.id === id ? { ...x, done: true, doneAt: stamp } : x)));
        setEarned(prev => prev + (XP_PER[t.rank] || 10), { at: stamp, kind: 'reward', points: XP_PER[t.rank] || 10, label: t.title });
        setS({ lifeCleared: (s.lifeCleared || 0) + 1 });
        if (s.sound) chime();
    };

    const removeOneDay = (t: Task) => {
        if (!t.seriesId || !t.forDay) { remove(t.id); return; }
        const day = t.forDay;
        const sid = t.seriesId;
        setSeries(prev => prev.map((x) => (x.id === sid ? { ...x, skip: (x.skip || []).concat([day]) } : x)));
        setTasks(prev => prev.filter((x) => x.id !== t.id));
        setDelAsk(null);
    };

    const removeSeries = (sid: string) => {
        // stop it repeating and clear what it still owes. quests already completed stay as history.
        setSeries(prev => prev.filter((x) => x.id !== sid));
        setTasks(prev => prev.filter((t) => !(t.seriesId === sid && !t.done)));
        setDelAsk(null);
        setConfirmId(null);
        flash(L.seriesGone);
    };

    const remove = (id: string) => {
        setTasks(prev => prev.filter(t => t.id !== id));
        setConfirmId(null);
    };

    const snooze = () => {
        const id = alarmId;
        const t = id ? tasks.find(x => x.id === id) : undefined;
        if (id && t) {
            const now2 = Date.now();
            const five = now2 + 5 * 60000;
            // never push the start past the end: five minutes if it fits, otherwise one last nudge before the deadline
            const next = five < t.endAt ? five : (t.endAt - now2 > 30000 ? now2 + 30000 : 0);
            if (next) {
                alarmedNow.current.delete(id);
                setTasks(prev => prev.map(x => (x.id === id ? { ...x, startAt: next, notified: false } : x)));
            }
        }
        setAlarmId(null);
    };

    const makeCode = () => encodeBackup({ tasks, xp, settings: s, profile, series, alarms });

    const openCode = () => { setCode(makeCode()); setCodeOpen(true); setError(''); };

    const copyCode = () => {
        const txt = code || makeCode();
        const done = () => flash(L.copied);
        try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(txt).then(done).catch(() => fallbackCopy(txt, done));
                return;
            }
        } catch (e) { /* fall through */ }
        fallbackCopy(txt, done);
    };

    const fallbackCopy = (txt: string, done: () => void) => {
        try {
            const ta = document.createElement('textarea');
            ta.value = txt; ta.style.position = 'fixed'; ta.style.opacity = '0';
            document.body.appendChild(ta); ta.select();
            document.execCommand('copy');
            document.body.removeChild(ta);
            done();
        } catch (e) { flash(L.badCode); }
    };

    const loadCode = () => {
        const p = decodeBackup(code);
        if (!p) { setError(L.badCode); return; }
        setTasks(p.tasks);
        // the code carries a balance, not a ledger: keep the total already taken as penalties here, and
        // let the earned side absorb it, so a restore can never hand a charged penalty back
        const keptLost = Math.max(0, Number(store.ledger.lost) || 0);
        setLedger({ earned: p.xp + keptLost, lost: keptLost }, { at: Date.now(), kind: 'restore', points: p.xp, label: '' });
        // the weekly series travel with the code too, skip list and all: without this a restore kept the
        // quests but lost the schedule that made them, and a day he deleted came straight back
        setSeries(p.series);
        if (p.profile) setProfile(p.profile);
        setSettings(p.settings);
        setCodeOpen(false); setError('');
        flash(L.loaded);
    };

    const bridge = (window as unknown as { AndroidBridge?: {
        testReminder?: (s: number) => void; requestNotifications?: () => void; testState?: () => string; cancelTest?: () => void; testAlarm?: (s: number) => void;
        updateState?: () => string; updateCheck?: (force: boolean) => void; updateDownload?: () => void; updateInstall?: () => void; updateInstallSettings?: () => void;
    } }).AndroidBridge;
    const canUpdate = !!(bridge && typeof bridge.updateState === 'function');

    /* the native checker answers on these two names; nothing here touches the network */
    useEffect(() => {
        const w = window as unknown as { sysUpdate?: (s: string) => void; sysUpdateProgress?: (p: number) => void };
        w.sysUpdate = (raw: string) => {
            try {
                const o = JSON.parse(raw) as UpdInfo;
                if (o.state === 'ready' || o.state === 'installing' || o.state === 'failed' || o.state === 'permission') {
                    // these answers carry only the new state, so they keep the version and the notes already on screen
                    setUpd((prev) => ({ ...(prev || { state: 'current' }), ...o }));
                } else {
                    setUpd(o);
                }
                if (o.state !== 'downloading') setUpdPct(-1);
            } catch (e) { /* a garbled answer leaves the block as it was */ }
        };
        w.sysUpdateProgress = (p: number) => setUpdPct(p);
        return () => { delete w.sysUpdate; delete w.sysUpdateProgress; };
    }, []);

    /* opening الإعدادات reads the last answer; it never starts a check on its own */
    useEffect(() => {
        if (view !== 'settings' || !bridge || typeof bridge.updateState !== 'function') return;
        try {
            const raw = bridge.updateState();
            if (raw) setUpd(JSON.parse(raw) as UpdInfo);
        } catch (e) { /* the block stays on "up to date" */ }
    }, [view]);

    const updState = upd ? upd.state : 'current';
    const updBusy = updState === 'checking' || updState === 'downloading';
    const updCheck = (force: boolean) => {
        if (!bridge || typeof bridge.updateCheck !== 'function') { setUpd({ state: 'current' }); return; }
        setUpdPct(-1);
        setUpd((prev) => ({ ...(prev || { state: 'current' }), state: 'checking' }));
        try { bridge.updateCheck(force); } catch (e) { setUpd((prev) => ({ ...(prev || {}), state: 'failed' })); }
    };
    const updDownload = () => {
        if (!bridge || typeof bridge.updateDownload !== 'function') return;
        setUpdPct(0);
        setUpd((prev) => ({ ...(prev || {}), state: 'downloading' }));
        try { bridge.updateDownload(); } catch (e) { setUpd((prev) => ({ ...(prev || {}), state: 'failed' })); setUpdPct(-1); }
    };
    const updInstall = () => {
        if (!bridge || typeof bridge.updateInstall !== 'function') return;
        try { bridge.updateInstall(); } catch (e) { setUpd((prev) => ({ ...(prev || {}), state: 'failed' })); }
    };
    const updOpenSettings = () => {
        if (!bridge || typeof bridge.updateInstallSettings !== 'function') return;
        try { bridge.updateInstallSettings(); } catch (e) { /* nothing to open */ }
    };
    const canTest = !!(bridge && typeof bridge.testReminder === 'function');
    const fireTest = () => {
        if (!bridge || typeof bridge.testReminder !== 'function') return;
        try {
            if (typeof bridge.requestNotifications === 'function') bridge.requestNotifications();
            bridge.testReminder(120);
            setTestAt(Date.now() + 120000);
            setTestNative('pending');
            flash(L.testRemindHint);
        } catch (e) { flash(L.testRemindHint); }
    };
    /** stop: cancel the test alarm if it has not fired, and clear the notification if it is ringing */
    const stopTest = () => {
        try {
            const b = (window as unknown as { AndroidBridge?: { cancelTest?: () => void } }).AndroidBridge;
            if (b && typeof b.cancelTest === 'function') b.cancelTest();
        } catch (e) { /* not in the Android shell */ }
        setTestAt(0);
        setTestNative('none');
        flash(L.testStopped);
    };
    const testLeft = testAt > now ? Math.ceil((testAt - now) / 1000) : 0;
    // the stop control only exists while a test is really on its way or still ringing
    const testLive = (testAt > 0 && now < testAt + 45000) || testNative !== 'none';

    useEffect(() => {
        const read = () => {
            try {
                const b = (window as unknown as { AndroidBridge?: { testState?: () => string } }).AndroidBridge;
                if (b && typeof b.testState === 'function') setTestNative(b.testState() || 'none');
            } catch (e) { /* not in the Android shell */ }
        };
        read();
        const iv = window.setInterval(read, 2000);
        document.addEventListener('visibilitychange', read);
        return () => { window.clearInterval(iv); document.removeEventListener('visibilitychange', read); };
    }, []);

    const markSeen = () => {
        setSeenIntro(true);
        try { window.localStorage.setItem('sysquest.intro.v1', '1'); } catch (e) { /* storage unavailable */ }
        mirrorNow();
    };
    // a name has to be a real one: the button stays shut until there is something that is not just spaces
    const nameOk = nameDraft.trim().length > 0;
    const startApp = () => {
        const clean = nameDraft.trim();
        if (!clean) { nameRef.current?.focus(); return; }
        setProfile({ name: clean, createdAt: Date.now() });
        markSeen();
        setView('status');
    };

    // the name field is the only way in now, so it is ready to type in the moment the screen opens
    useEffect(() => {
        if (seenIntro) return;
        const t = window.setTimeout(() => { try { nameRef.current?.focus(); } catch (e) { /* ignore */ } }, 120);
        return () => window.clearTimeout(t);
    }, [seenIntro]);

/* the sound he added from his phone, as the app keeps it */
type ToneItem = { id: string; name: string; missing: boolean };

    /* ---------- wake-up alarms ---------- */
    const alarms = store.data.alarms;
    const [alarmForm, setAlarmForm] = useState<null | { id?: string; label: string; h: number; mi: number; days: number[]; once: boolean; ringMin: number; snoozeMin: number; tone: string }>(null);
    const [alarmErr, setAlarmErr] = useState('');
    const [alarmPerms, setAlarmPerms] = useState('1|1|0');
    const [alarmPreview, setAlarmPreview] = useState('');
    const [toneLib, setToneLib] = useState<ToneItem[]>([]);
    /** the tone list lives in its own sheet so the alarm sheet stays one screen */
    const [toneSheet, setToneSheet] = useState(false);
    /** our own drag clock: two wheels, hour and minute, snapped when he lets go */
    const [wheel, setWheel] = useState<null | { h: number; m: number; onTime: (t: string) => void }>(null);
    const wheelH = useRef<HTMLDivElement | null>(null);
    const wheelM = useRef<HTMLDivElement | null>(null);
    const wheelA = useRef<HTMLDivElement | null>(null);
    const WHEEL_ITEM = 46;
    /** opening the wheel puts it on the time he already has, once */
    const wheelInit = useRef(false);
    useEffect(() => {
        if (!wheel) { wheelInit.current = false; return; }
        if (wheelInit.current) return;
        wheelInit.current = true;
        const t = window.setTimeout(() => {
            if (wheelA.current) wheelA.current.scrollTop = (wheel.h >= 12 ? 1 : 0) * WHEEL_ITEM;
            if (wheelH.current) wheelH.current.scrollTop = (((wheel.h % 12) || 12) - 1) * WHEEL_ITEM;
            if (wheelM.current) wheelM.current.scrollTop = wheel.m * WHEEL_ITEM;
        }, 40);
        return () => window.clearTimeout(t);
    }, [wheel]);
    const [alarmDnd, setAlarmDnd] = useState(false);
    const [alarmDndOk, setAlarmDndOk] = useState(false);

    /** the next moment an alarm rings, worked out the same way the phone works it out */
    const nextAlarmAt = (a: Alarm): number => {
        if (!a.enabled) return 0;
        const t = Date.now();
        if (a.onceDate) {
            const d = new Date(a.onceDate + 'T00:00:00');
            d.setHours(a.hour, a.minute, 0, 0);
            const at = d.getTime();
            if (at > t) return at;
            // its own minute has already begun: it is due now, not in the past
            return t - at < 60000 ? t : 0;
        }
        if (!a.days.length) return 0;
        for (let i = 0; i < 8; i++) {
            const d = new Date();
            d.setDate(d.getDate() + i);
            d.setHours(a.hour, a.minute, 0, 0);
            if (d.getTime() <= t) {
                if (t - d.getTime() < 60000 && a.days.indexOf(d.getDay()) >= 0) return t;
                continue;
            }
            if (a.days.indexOf(d.getDay()) >= 0) return d.getTime();
        }
        return 0;
    };

    const nextAlarm = useMemo(() => {
        let at = 0;
        let which: Alarm | null = null;
        alarms.forEach((a) => {
            const n = nextAlarmAt(a);
            if (n && (!at || n < at)) { at = n; which = a; }
        });
        return { at, alarm: which as Alarm | null };
    }, [alarms, now]);

    /** «بعد ٣ س ١٢ د» / «بعد ٤٥ د» / «بعد يومين», from the moment that alarm is actually set for */
    const ringIn = (at: number): string => {
        if (!at) return '';
        const mins = Math.max(0, Math.round((at - now) / 60000));
        if (mins <= 0) return lang === 'ar' ? 'الآن' : 'now';
        const d = Math.floor(mins / 1440);
        const h = Math.floor((mins % 1440) / 60);
        const m = mins % 60;
        const parts: string[] = [];
        if (d) parts.push(lang === 'ar' ? (d === 1 ? 'يوم' : d === 2 ? 'يومين' : d <= 10 ? d + ' أيام' : d + ' يوم') : d + (d === 1 ? ' day' : ' days'));
        if (h) parts.push(lang === 'ar' ? h + ' س' : h + 'h');
        if (m && !d) parts.push(lang === 'ar' ? m + ' د' : m + 'm');
        if (!parts.length) return lang === 'ar' ? 'الآن' : 'now';
        return (lang === 'ar' ? 'بعد ' : 'in ') + parts.join(lang === 'ar' ? ' و' : ' ');
    };

    const untilText = (ms: number) => {
        const m = Math.max(0, Math.round(ms / 60000));
        const h = Math.floor(m / 60);
        const hs = lang === 'ar' ? ' س ' : 'h ';
        const ds = lang === 'ar' ? ' د' : 'm';
        return h > 0 ? h + hs + (m % 60) + ds : m + ds;
    };

    const alarmDaysText = (a: Alarm) => {
        if (a.onceDate) {
            const d = new Date(a.onceDate + 'T00:00:00');
            const ended = a.onceDate < ymd(new Date());
            return L.alarmOnceTag + ' · ' + dayLabel(d.getTime(), lang) + (ended ? ' · ' + L.alarmEnded : '');
        }
        return a.days.length ? a.days.map((wd) => (lang === 'ar' ? WD_AR_SHORT[wd] : WD_EN_SHORT[wd])).join(' ') : L.alarmNone;
    };

    const openAlarmForm = (a?: Alarm) => {
        audio();
        autoPick.current = false;
        setToneSheet(false);
        setAlarmErr('');
        setAlarmForm(a
            ? { id: a.id, label: a.label, h: a.hour, mi: a.minute, days: a.days.slice(), once: !!a.onceDate, ringMin: a.ringMin || 5, snoozeMin: a.snoozeMin || 5, tone: a.tone && (a.tone === 'system' || a.tone.indexOf('tn') === 0) ? a.tone : 'system' }
            : { label: '', h: 7, mi: 0, days: [], once: false, ringMin: 5, snoozeMin: 5, tone: 'system' });
        readToneLib();
        stopTone();
    };

    const MINS = [1, 3, 5, 10, 15];
    const nextOf = (arr: number[], v: number) => arr[(Math.max(0, arr.indexOf(v)) + 1) % arr.length];
    const toneLabel = (id: string) => {
        if (!id || id === 'system') return L.alarmToneDefault;
        const t = toneLib.find((x) => x.id === id);
        return t ? t.name + (t.missing ? ' · ' + L.alarmToneMissing : '') : L.alarmToneDefault;
    };

    /** a new alarm opens the clock by itself: the first thing he does is set the time */
    const autoPick = useRef(false);
    useEffect(() => {
        if (!alarmForm || alarmForm.id) return;
        if (autoPick.current) return;
        autoPick.current = true;
        const t = window.setTimeout(() => {
            const el = document.querySelector('.sys-alsheet .sys-timeover') as HTMLInputElement | null;
            if (!el) return;
            try {
                el.focus();
                const withPicker = el as unknown as { showPicker?: () => void };
                if (typeof withPicker.showPicker === 'function') withPicker.showPicker();
                else el.click();
            } catch (e) { try { el.click(); } catch (e2) { /* leave it to him */ } }
        }, 80);
        return () => window.clearTimeout(t);
    }, [alarmForm]);

    /** a one-off rings at the next time that clock comes round */
    const onceDateFor = (h: number, mi: number) => {
        const d = new Date();
        d.setHours(h, mi, 0, 0);
        if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1);
        return ymd(d);
    };

    const saveAlarm = () => {
        if (!alarmForm) return;
        if (!alarmForm.once && alarmForm.days.length === 0) { setAlarmErr(L.alarmNeedDay); return; }
        const days = alarmForm.once ? [] : alarmForm.days.slice().sort();
        const onceDate = alarmForm.once ? onceDateFor(alarmForm.h, alarmForm.mi) : undefined;
        const base = {
            label: alarmForm.label.trim(), hour: alarmForm.h, minute: alarmForm.mi, days, onceDate,
            ringMin: Math.max(1, alarmForm.ringMin), snoozeMin: Math.max(1, alarmForm.snoozeMin), tone: alarmForm.tone,
        };
        if (alarmForm.id) {
            const id = alarmForm.id;
            setAlarms((prev) => prev.map((a) => (a.id === id ? { ...a, ...base } : a)));
        } else {
            setAlarms((prev) => prev.concat([{ id: 'al' + Math.random().toString(36).slice(2, 9), enabled: true, ...base }]));
        }
        setAlarmForm(null); setAlarmErr('');
        flash(L.alarmSaved);
    };

    const alarmBridge = () => (window as unknown as { AndroidBridge?: {
        previewTone?: (tone: string, id: string) => void;
        stopPreview?: () => void;
        toneList?: () => string;
        addTone?: () => void;
        removeTone?: (id: string) => void;
        setAlarmDnd?: (on: boolean) => void;
        alarmDndState?: () => string;
    } }).AndroidBridge;

    /** one tone, once, so he hears it before choosing it */
    const previewTone = (tone: string) => {
        const b = alarmBridge();
        if (!b || typeof b.previewTone !== 'function') { flash(L.alarmNoSound); return; }
        try {
            b.previewTone(tone, alarmForm && alarmForm.id ? alarmForm.id : '');
            setAlarmPreview(tone);
            window.setTimeout(() => setAlarmPreview((cur) => (cur === tone ? '' : cur)), 6500);
        } catch (e) { flash(L.alarmNoSound); }
    };
    const stopTone = () => {
        const b = alarmBridge();
        if (b && typeof b.stopPreview === 'function') { try { b.stopPreview(); } catch (e) { /* not in the shell */ } }
        setAlarmPreview('');
    };
    /** the tones he added from his phone, as the app has them right now */
    const readToneLib = () => {
        const b = alarmBridge();
        if (!b || typeof b.toneList !== 'function') { setToneLib([]); return; }
        try {
            const arr = JSON.parse(b.toneList() || '[]') as { id?: string; name?: string; missing?: boolean }[];
            setToneLib(arr.map((t) => ({ id: String(t.id || ''), name: String(t.name || t.id || ''), missing: !!t.missing })));
        } catch (e) { setToneLib([]); }
    };
    const addToneFile = () => {
        const b = alarmBridge();
        if (!b || typeof b.addTone !== 'function') { flash(L.alarmNoSound); return; }
        try { b.addTone(); } catch (e) { flash(L.alarmNoSound); }
    };
    /** a removed tone never leaves an alarm silent: anything using it moves to the phone default */
    const dropTone = (id: string) => {
        const b = alarmBridge();
        if (b && typeof b.removeTone === 'function') { try { b.removeTone(id); } catch (e) { /* not in the shell */ } }
        setToneLib((prev) => prev.filter((t) => t.id !== id));
        setAlarmForm((f) => (f && f.tone === id ? { ...f, tone: 'system' } : f));
        if (alarmPreview === id) stopTone();
    };
    const setDnd = (on: boolean) => {
        const b = alarmBridge();
        if (!b || typeof b.setAlarmDnd !== 'function') return;
        try { b.setAlarmDnd(on); setAlarmDnd(on); } catch (e) { /* not in the shell */ }
    };

    useEffect(() => {
        const read = () => {
            const b = alarmBridge();
            if (!b || typeof b.alarmDndState !== 'function') return;
            try {
                const st = (b.alarmDndState() || '').split('|');
                setAlarmDnd(st[0] === 'on' || st[0] === '1');
                setAlarmDndOk(st[1] === 'granted' || st[1] === '1');
            } catch (e) { /* not in the shell */ }
        };
        read();
        const iv = window.setInterval(read, 5000);
        return () => window.clearInterval(iv);
    }, []);

    useEffect(() => {
        const w = window as unknown as { toneAdded?: (id: string, name: string) => void };
        w.toneAdded = (id: string, name: string) => {
            if (!id) return;
            readToneLib();
            setAlarmForm((f) => (f ? { ...f, tone: id } : f));
            if (name) flash(name);
        };
        return () => { delete w.toneAdded; };
    }, []);

    const toggleAlarm = (a: Alarm) => setAlarms((prev) => prev.map((x) => (x.id === a.id ? { ...x, enabled: !x.enabled } : x)));
    const removeAlarm = (id: string) => { setAlarms((prev) => prev.filter((x) => x.id !== id)); flash(L.alarmGone); };

    // hand the list to Android, which is what actually makes an alarm ring
    useEffect(() => {
        try {
            const b = (window as unknown as { AndroidBridge?: { alarmsSync?: (s: string) => void } }).AndroidBridge;
            if (b && typeof b.alarmsSync === 'function') b.alarmsSync(JSON.stringify(alarms));
        } catch (e) { /* not in the Android shell */ }
    }, [alarms]);

    // a slot he switched the alarm on for rings at its own start time, through the same machinery
    useEffect(() => {
        try {
            const b = (window as unknown as { AndroidBridge?: { slotAlarmsSync?: (s: string) => void } }).AndroidBridge;
            if (!b || typeof b.slotAlarmsSync !== 'function') return;
            const list = tasks.filter((t) => t.alarm && t.startAt !== null && !t.done).map((t) => {
                const d = new Date(t.startAt as number);
                const date = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
                return {
                    id: 'slot:' + t.id, label: t.title, hour: d.getHours(), minute: d.getMinutes(),
                    days: [], onceDate: date, enabled: true, ringMin: 5, snoozeMin: 5, tone: 't1',
                };
            });
            b.slotAlarmsSync(JSON.stringify(list));
        } catch (e) { /* not in the Android shell */ }
    }, [tasks]);

    // the three things Android can refuse: exact alarms, the full-screen alarm, and battery freedom
    const readPerms = () => {
        try {
            const b = (window as unknown as { AndroidBridge?: { alarmPerms?: () => string } }).AndroidBridge;
            if (b && typeof b.alarmPerms === 'function') setAlarmPerms(b.alarmPerms() || '1|1|0');
        } catch (e) { /* not in the Android shell */ }
    };

    useEffect(() => {
        readPerms();
        const iv = window.setInterval(readPerms, 5000);
        document.addEventListener('visibilitychange', readPerms);
        window.addEventListener('focus', readPerms);
        // the Android side fires this the moment he comes back from a permission screen
        window.addEventListener('sysresume', readPerms);
        const w = window as unknown as { permsChanged?: () => void };
        w.permsChanged = readPerms;
        return () => {
            window.clearInterval(iv);
            document.removeEventListener('visibilitychange', readPerms);
            window.removeEventListener('focus', readPerms);
            window.removeEventListener('sysresume', readPerms);
            delete w.permsChanged;
        };
    }, []);

    /** the wording clears the moment he allows it, not on the next five-second tick */
    const openPerm = (which: 'exact' | 'full' | 'batt') => {
        const b = (window as unknown as { AndroidBridge?: { openExactAlarmSettings?: () => void; openFullScreenSettings?: () => void; openBatterySettings?: () => void } }).AndroidBridge;
        if (!b) return;
        if (which === 'exact' && b.openExactAlarmSettings) b.openExactAlarmSettings();
        if (which === 'full' && b.openFullScreenSettings) b.openFullScreenSettings();
        if (which === 'batt' && b.openBatterySettings) b.openBatterySettings();
        [120, 300, 700, 1200, 2000, 3000, 4500].forEach((ms) => window.setTimeout(readPerms, ms));
    };


    /* ---------- the week schedule ---------- */
    const [planForm, setPlanForm] = useState<null | { dayKey: string; title: string; start: string; end: string; rank: Rank; repeat: boolean; alarm: boolean; id?: string }>(null);
    const [planSlot, setPlanSlot] = useState<Task | null>(null);
    const [planErr, setPlanErr] = useState('');
    const planBodyRef = useRef<HTMLDivElement | null>(null);

    /** the week he is looking at: Saturday to Friday, the Arabic week, today inside it */
    const planWeek = useMemo(() => {
        const t = new Date();
        const back = (t.getDay() + 1) % 7;
        const sat = new Date(t.getFullYear(), t.getMonth(), t.getDate() - back);
        const out: { key: string; wd: number; day: number; month: number; isToday: boolean }[] = [];
        for (let i = 0; i < 7; i++) {
            const d = new Date(sat.getFullYear(), sat.getMonth(), sat.getDate() + i);
            out.push({ key: ymd(d), wd: d.getDay(), day: d.getDate(), month: d.getMonth(), isToday: ymd(d) === todayKey });
        }
        return out;
    }, [todayKey]);

    /** every quest belongs to a day: the day a series gave it, or the day its start falls on */
    const planByDay = useMemo(() => {
        const map: Record<string, Task[]> = {};
        planWeek.forEach((d) => { map[d.key] = []; });
        tasks.forEach((t) => {
            const key = t.forDay || ymd(new Date(t.startAt === null ? t.endAt : t.startAt));
            if (map[key]) map[key].push(t);
        });
        Object.keys(map).forEach((k) => map[k].sort((a, b) => (a.startAt === null ? a.endAt : a.startAt) - (b.startAt === null ? b.endAt : b.startAt)));
        return map;
    }, [tasks, planWeek]);

    /** how many quests a day holds, said the way Arabic counts them */
    const planCount = (n: number) => {
        if (!n) return '';
        if (lang !== 'ar') return n + ' ' + (n === 1 ? 'quest' : 'quests');
        if (n === 1) return 'مهمة واحدة';
        if (n === 2) return 'مهمتان';
        if (n <= 10) return n + ' مهام';
        return n + ' مهمة';
    };

    const planDayName = (key: string) => {
        const d = planWeek.find((x) => x.key === key);
        if (!d) return '';
        return (lang === 'ar' ? WD_AR[d.wd] : WD_EN[d.wd]) + ' · ' + d.day + ' ' + (lang === 'ar' ? PLAN_MONTHS_AR[d.month] : PLAN_MONTHS_EN[d.month]);
    };

    const jumpToday = () => {
        const el = planBodyRef.current;
        if (!el) return;
        const card = el.querySelector('[data-day="' + todayKey + '"]') as HTMLElement | null;
        if (card) el.scrollTop = card.offsetTop - 4;
    };

    const openPlanAdd = (key: string) => {
        audio();
        setPlanErr('');
        const d = planWeek.find((x) => x.key === key);
        setPlanForm({ dayKey: key, title: '', start: '09:00', end: '', rank: 'C', repeat: !!d, alarm: false });
    };

    const openPlanEdit = (t: Task) => {
        audio();
        setPlanErr('');
        setPlanSlot(null);
        setPlanForm({
            dayKey: t.forDay || ymd(new Date(t.startAt === null ? t.endAt : t.startAt)),
            title: t.title,
            start: t.startAt === null ? '' : timeStr(t.startAt),
            end: timeStr(t.endAt),
            rank: t.rank,
            repeat: false,
            alarm: !!t.alarm,
            id: t.id,
        });
    };

    /** the two clock times he picked, laid on the day he picked */
    const planTimes = (dayKey: string, start: string, end: string) => {
        const d = planWeek.find((x) => x.key === dayKey);
        const base = d ? new Date(d.key + 'T00:00:00').getTime() : startOfDay(new Date());
        const sp = start.split(':');
        const ep = end.split(':');
        const startMin = (Number(sp[0]) || 0) * 60 + (Number(sp[1]) || 0);
        const endMin = (Number(ep[0]) || 0) * 60 + (Number(ep[1]) || 0);
        const startAt = base + startMin * 60000;
        let endAt = base + endMin * 60000;
        // an end at or before the start runs past midnight, exactly like the quest form
        if (endAt <= startAt) endAt += 86400000;
        return { startAt, endAt, startMin, endMin };
    };

    const savePlan = () => {
        if (!planForm) return;
        const clean = planForm.title.trim();
        if (!clean) { setPlanErr(L.planNeedTitle); return; }
        if (!planForm.start || !planForm.end) { setPlanErr(L.planNeedEnd); return; }
        const { startAt, endAt, startMin, endMin } = planTimes(planForm.dayKey, planForm.start, planForm.end);
        if (planForm.id) {
            const id = planForm.id;
            setTasks((prev) => prev.map((x) => (x.id === id ? { ...x, title: clean, startAt, endAt, alarm: planForm.alarm } : x)));
            setPlanForm(null);
            setPlanErr('');
            flash(L.planAdded);
            return;
        }
        const d = planWeek.find((x) => x.key === planForm.dayKey);
        if (planForm.repeat && d) {
            const ser: Series = {
                id: 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
                title: clean,
                rank: planForm.rank,
                days: [d.wd],
                times: { [String(d.wd)]: { startMin, endMin } },
                skip: [],
                alarm: planForm.alarm,
                createdAt: Date.now(),
            };
            // a series he is creating now owes nothing from before today: a past weekday would
            // otherwise appear as a missed occurrence and charge him a penalty for a slot he just made
            const from = new Date();
            from.setHours(0, 0, 0, 0);
            const to = new Date();
            to.setDate(to.getDate() + 14);
            const fresh = buildOccurrences([ser], new Set(tasks.map((t) => t.id)), from, to);
            setSeries((prev) => prev.concat([ser]));
            setTasks((prev) => prev.concat(fresh));
        } else {
            setTasks((prev) => prev.concat([{
                id: 'q' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
                title: clean, startAt, endAt, rank: planForm.rank,
                done: false, doneAt: 0, notified: false, penalized: false,
                forDay: planForm.dayKey, alarm: planForm.alarm,
            }]));
        }
        setPlanForm(null);
        setPlanErr('');
        if (s.sound) chime();
        flash(L.planAdded);
    };

    const shiftToDay = (ts: number | null, key: string) => {
        if (ts === null) return null;
        const d = planWeek.find((x) => x.key === key);
        const base = d ? new Date(d.key + 'T00:00:00').getTime() : startOfDay(new Date());
        return base + (ts - startOfDay(new Date(ts)));
    };

    /** moving a slot keeps its clock times and changes only the day it lands on */
    const moveSlot = (t: Task, key: string) => {
        const ns = shiftToDay(t.startAt, key);
        const ne = shiftToDay(t.endAt, key) as number;
        if (t.seriesId && t.forDay) {
            // the series keeps its own days; this one day is skipped and the slot becomes its own quest
            const sid = t.seriesId;
            const day = t.forDay;
            setSeries((prev) => prev.map((x) => (x.id === sid ? { ...x, skip: (x.skip || []).concat([day]) } : x)));
            setTasks((prev) => prev.map((x) => (x.id === t.id ? { ...x, startAt: ns, endAt: ne, seriesId: undefined, forDay: key } : x)));
        } else {
            setTasks((prev) => prev.map((x) => (x.id === t.id ? { ...x, startAt: ns, endAt: ne, forDay: key } : x)));
        }
        setPlanSlot(null);
        flash(L.planMoved);
    };

    const copySlot = (t: Task, key: string) => {
        const ns = shiftToDay(t.startAt, key);
        const ne = shiftToDay(t.endAt, key) as number;
        setTasks((prev) => prev.concat([{
            ...t,
            id: 'q' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
            startAt: ns, endAt: ne, done: false, doneAt: 0, notified: false, penalized: false,
            seriesId: undefined, forDay: key,
        }]));
        setPlanSlot(null);
        flash(L.planCopied);
    };

    const delSlot = (t: Task) => {
        setPlanSlot(null);
        if (t.seriesId && t.forDay) removeOneDay(t); else remove(t.id);
        flash(L.planGone);
    };

    const alarmTask = alarmId ? tasks.find(t => t.id === alarmId) : undefined;
    const stamp = new Date(now);
    const corners = <><i className="sys-cnr tl" /><i className="sys-cnr tr" /><i className="sys-cnr bl" /><i className="sys-cnr br" /></>;
    const head = (label: string, right?: React.ReactNode) => (
        <header className="sys-winhead">
            <span className="sys-icontile"><span className="sys-icircle">!</span></span>
            <div className="sys-headtile"><span className="sys-wintitle">{label}</span></div>
            {right || <span className="sys-headend" />}
        </header>
    );

    /* ---------- first run: the name screen, full height ---------- */
    if (!seenIntro) {
        return <div className={'sys-app lang-' + lang} dir={lang === 'ar' ? 'rtl' : 'ltr'} lang={lang}>
            <div className="sys-bezel t" />
            <div className="sys-hud">
                <span className="sys-hud-l">{L.hud}<b className="sys-build">{'\u00A0\u00B7 ' + BUILD}</b></span>
                <span className="sys-hud-r">{h12(stamp.getHours())}:{pad(stamp.getMinutes())}:{pad(stamp.getSeconds())} {ap(stamp.getHours())}</span>
            </div>
            <main className="sys-main">
                <section className="sys-win">
                    {corners}
                    <div className="sys-body fr-body">
                        <div className="fr-brand">
                            <div className="fr-name">{L.appName}</div>
                            <div className="fr-sub">SYSTEM · QUESTS</div>
                        </div>
                        <div className="fr-mid">
                            <p className="fr-lead">{L.welcomeA}</p>
                            <label className="sys-field fr-field">
                                <span className="sys-lab">{L.nameLab}</span>
                                <input ref={nameRef} className="sys-input fr-input"
                                    value={nameDraft} maxLength={24} placeholder={L.namePh} enterKeyHint="done"
                                    onKeyDown={e => { if (e.key === 'Enter') startApp(); }}
                                    onChange={e => setNameDraft(e.target.value)} />
                            </label>
                        </div>
                        <div className="fr-actions">
                            <button type="button" disabled={!nameOk} aria-disabled={!nameOk}
                                className={'sys-btn solid fr-start' + (nameOk ? '' : ' is-off')} onClick={startApp}>{L.start}</button>
                        </div>
                    </div>
                </section>
            </main>
            <div className="sys-bezel b" />
        </div>;
    }

    return <div className={'sys-app lang-' + lang} dir={lang === 'ar' ? 'rtl' : 'ltr'} lang={lang}>
        <div className="sys-bezel t" />
        <div className="sys-hud">
            <span className="sys-hud-l">{L.hud}<b className="sys-build">{'\u00A0\u00B7 ' + BUILD}</b></span>
            <span className="sys-hud-r">{h12(stamp.getHours())}:{pad(stamp.getMinutes())}:{pad(stamp.getSeconds())} {ap(stamp.getHours())}</span>
        </div>

        <main className="sys-main">
            {view === 'status' && <section className="sys-win">
                {corners}
                {head(L.status)}
                <div className="sys-body sys-statusbody">
                    {tasksSaved.message ? <p className="sys-note warn">{tasksSaved.message}</p> : null}
                    <div className="sys-status">
                        <div>
                            <div className="sys-lvl">{level}</div>
                            <div className="sys-lvlcap">{L.level}</div>
                        </div>
                        <div className="sys-idblock">
                            <div className="sys-idrow">
                                <span className="sys-k">{L.rank}</span>
                                {rankOf(xp).charAt(0) === 'S'
                                    ? <span className={'sys-badge b' + (rankOf(xp) === 'S' ? '1' : rankOf(xp) === 'S2' ? '2' : '3')} />
                                    : null}
                                <span className={'sys-v prank prank-' + rankOf(xp)}>{rankOf(xp)}</span>
                            </div>
                            {isLegendary(rankOf(xp)) ? <div className="sys-legend">{L.legendary}</div> : null}
                            <div className="sys-idrow"><span className="sys-k">{L.title}</span><span className="sys-v">{profile && profile.name ? profile.name : L.noName}</span></div>
                        </div>
                    </div>
                    <div className="sys-rowslist">
                        <div className="sys-lrow"><span>{L.totalCleared}</span><b>{cleared.length}</b></div>
                        <div className="sys-lrow"><span>{L.totalXp}</span><b dir="ltr">{xp}</b></div>
                        <div className="sys-lrow"><span>{L.nextRank}</span><b className="sys-lval">{nextRank(xp) ? nextRank(xp)!.rank + ' · ' + nextRank(xp)!.need + ' ' + L.pointsWord : L.maxRank}</b></div>
                        <div className="sys-lrow"><span>{L.nextQuest}</span><b className="sys-lval">{active.length > 0 ? active[0].title : L.noneYet}</b></div>
                        {active.length > 0 ? <div className="sys-lrow"><span>{L.due}</span><b dir="ltr">{timeStr(active[0].endAt)} · {dayLabel(active[0].endAt, lang)}</b></div> : null}
                    </div>
                    <div className="sys-moves">
                        <div className="sys-movhead">{L.movesTitle}</div>
                        {moves.length === 0 ? <div className="sys-movempty">{L.movesEmpty}</div> : moves.map((m, i) => <div className="sys-movrow" key={i}>
                            <span className={'sys-movpts ' + (m.points < 0 ? 'neg' : 'pos')} dir="ltr">{m.points > 0 ? '+' + m.points : m.points}</span>
                            <span className="sys-movlab">{m.kind === 'reward' ? L.mvReward : m.kind === 'untick' ? L.mvUntick : m.kind === 'penalty' ? L.mvPenalty : m.kind === 'restore' ? L.mvRestore : L.mvStart}{m.label ? ' · ' + m.label : ''}</span>
                            <span className="sys-movtime" dir="ltr">{timeStr(m.at)}</span>
                        </div>)}
                    </div>
                    {tasks.length === 0 ? <div className="sys-empty sys-empty-first">
                        <div className="sys-empty-t">{L.emptyTitle}</div>
                        <div className="sys-empty-a">{L.emptyAll}</div>
                        <button type="button" className="sys-btn solid sys-emptybtn" onClick={() => { setView('quests'); setForm(true); }}>+ {L.addQuest}</button>
                    </div> : null}
                    <div className="sys-panels">
                    <div className="sys-panel">
                        <div className="sys-barline">
                            <span className="sys-barlab">{L.exp}</span>
                            <div className="sys-bar"><span style={{ width: pct + '%' }} /></div>
                            <span className="sys-barnum" dir="ltr">{pct}/100</span>
                        </div>
                    </div>
                    <div className="sys-panel sys-stats">
                        <div><b>{active.length}</b><span>{L.stActive}</span></div>
                        <div><b>{dayNo}</b><span>{L.stToday}</span></div>
                        <div><b>{cleared.length}</b><span>{L.stCleared}</span></div>
                    </div>
                    </div>
                </div>
            </section>}

            {view === 'quests' && <section className={'sys-win sys-win-quests' + (alarmTask ? ' alarmwin' : '')}>
                {corners}
                {head(alarmTask ? L.notification : form ? L.newQuest : L.quests,
                    form ? <button type="button" className="sys-winx" aria-label="close" onClick={() => setForm(false)}>✕</button>
                        : alarmTask ? undefined
                            : <button type="button" className={'sys-wkbtn' + (weekMode ? ' on' : '')} onClick={() => setWeekMode((v) => !v)}>{L.weekBtn}</button>)}

                {alarmTask && <div className="sys-body sys-alarmbody">
                    <div className="sys-alarmmsg">{L.alarmMsg}</div>
                    <div className="sys-alarmq">{alarmTask.title}</div>
                    {pen ? <div className="sys-penalty"><span>{L.penaltyLab}</span>{pen}</div> : null}
                    <div className="sys-alarmmeta">{L.fEnd}: <b dir="ltr">{timeStr(alarmTask.endAt)}</b> · {dayLabel(alarmTask.endAt, lang)}</div>
                    <div className="sys-alarmmeta">{L.penaltyXpLab}: {penaltyFor(alarmTask.rank)} {L.pointsWord} · {L.rank} {alarmTask.rank}</div>
                    <div className="sys-btnrow">
                        <button type="button" className="sys-btn solid" onClick={() => { const id = alarmTask.id; setAlarmId(null); complete(id); }}>{L.clear}</button>
                        <button type="button" className="sys-btn ghost" onClick={snooze}>{L.snooze}</button>
                        <button type="button" className="sys-btn ghost" onClick={() => setAlarmId(null)}>{L.close}</button>
                    </div>
                </div>}

                {!alarmTask && form && <div className="sys-body sys-formbody">
                    <label className="sys-field">
                        <span className="sys-lab">{L.fTitle}</span>
                        <input className={'sys-input' + (errField === 'title' ? ' bad' : '')} value={title} maxLength={120} placeholder={L.phTitle}
                            onChange={e => { setTitle(e.target.value); if (errField === 'title') { setError(''); setErrField(''); } }} />
                        {errField === 'title' && error ? <div className="sys-err">{error}</div> : null}
                    </label>
                    <div className="sys-field">
                        <span className="sys-lab">{L.fStart}</span>
                        {timeField({
                            hhmm: startWhen ? startWhen.slice(11, 16) : '',
                            label: startWhen ? timeStr(new Date(startWhen).getTime()) : '',
                            day: startWhen ? dayLabel(new Date(startWhen).getTime(), lang) : '',
                            onTime: (t) => setOneTime('start', t),
                            bad: errField === 'start',
                            icon: '⌚',
                        })}
                        {startWhen ? <div className="sys-daychips">
                            {[0, 1, 2].map((k) => <button key={k} type="button" className="sys-daychip" onClick={() => shiftOneDay('start', k)}>
                                {[L.today, L.tomorrow, L.dayAfter][k]}
                            </button>)}
                        </div> : null}
                    </div>
                    {errField === 'start' && error ? <div className="sys-err">{error}</div> : null}
                    <div className="sys-field">
                        <span className="sys-lab">{L.fEnd}</span>
                        {timeField({
                            hhmm: endWhen ? endWhen.slice(11, 16) : '',
                            label: endWhen ? timeStr(new Date(endWhen).getTime()) : '',
                            day: endWhen ? dayLabel(new Date(endWhen).getTime(), lang) : '',
                            hint: L.endHint,
                            empty: !endWhen,
                            bad: endBad,
                            onTime: (t) => setOneTime('end', t),
                            icon: '⌛',
                        })}
                        {endWhen ? <div className="sys-daychips">
                            {[0, 1, 2].map((k) => <button key={k} type="button" className="sys-daychip" onClick={() => shiftOneDay('end', k)}>
                                {[L.today, L.tomorrow, L.dayAfter][k]}
                            </button>)}
                        </div> : null}
                        {errField === 'end' && error ? <div className="sys-err">{error}</div> : null}
                    </div>
                    <div className="sys-field">
                        <span className="sys-lab">{L.fRank}</span>
                        <div className="sys-ranks">
                            {RANKS.map(r => <button key={r} type="button" className={'sys-rbtn r-' + r + (rank === r ? ' on' : '')} onClick={() => setRank(r)}>{r}</button>)}
                        </div>
                        <div className="sys-rule">{L.penaltyRule}</div>
                        <div className="sys-live">{L.penaltyLive} <b>{penaltyFor(rank)}</b> {L.pointsWord}</div>
                    </div>
                    <div className="sys-field">
                        <span className="sys-lab">{L.repeatLab}</span>
                        <div className="sys-wdchips">
                            {WEEK_ORDER.map((wd) => <button key={wd} type="button"
                                className={'sys-wd' + (repeat[wd] ? ' on' : '')}
                                onClick={() => toggleDay(wd)}>
                                {lang === 'ar' ? WD_AR_SHORT[wd] : WD_EN_SHORT[wd]}
                            </button>)}
                        </div>
                        <div className="sys-hint">{WEEK_ORDER.filter((wd) => !!repeat[wd]).length ? L.repeatOn : L.repeatOff}</div>
                        {WEEK_ORDER.filter((wd) => !!repeat[wd]).length ? <div className="sys-days">
                            {WEEK_ORDER.filter((wd) => !!repeat[wd]).map((wd) => <div key={wd} className="sys-dayrow">
                                <span className="sys-dayname">{lang === 'ar' ? WD_AR[wd] : WD_EN[wd]}</span>
                                {timeField({
                                    hhmm: repeat[wd].s.slice(11, 16),
                                    label: timeStr(new Date(repeat[wd].s).getTime()),
                                    onTime: (t) => setRepeatTime(wd, 'start', t),
                                    icon: '⌚',
                                    small: true,
                                })}
                                <span className="sys-dayarrow">→</span>
                                {timeField({
                                    hhmm: repeat[wd].e.slice(11, 16),
                                    label: timeStr(new Date(repeat[wd].e).getTime()),
                                    onTime: (t) => setRepeatTime(wd, 'end', t),
                                    icon: '⌛',
                                    small: true,
                                })}
                            </div>)}
                            <button type="button" className="sys-mini sys-copyall" onClick={copyTimesToAll}>{L.copyAll}</button>
                        </div> : null}
                        {errField === 'days' && error ? <div className="sys-err">{error}</div> : null}
                    </div>
                    {error && !errField ? <div className="sys-err">{error}</div> : null}
                    <div className="sys-btnrow">
                        <button type="button" className="sys-btn solid" onClick={addTask}>{L.accept}</button>
                        <button type="button" className="sys-btn ghost" onClick={() => setForm(false)}>{L.cancel}</button>
                    </div>
                </div>}

                {!alarmTask && !form && <>
                    {weekMode ? <div className="sys-week">
                        {weekDays.map((d) => <div key={d.key} className={'sys-wrow' + (d.isToday ? ' on' : '')}>
                            <div className="sys-wday">
                                <b>{lang === 'ar' ? WD_AR[d.wd] : WD_EN[d.wd]}</b>
                                <span dir="ltr">{pad(d.date.getDate())}/{pad(d.date.getMonth() + 1)}</span>
                            </div>
                            <div className="sys-wchips">
                                {d.items.length
                                    ? d.items.map((t) => <span key={t.id} className={'sys-wchip' + (t.done ? ' done' : t.endAt <= now ? ' late' : '')}>
                                        <b dir="ltr">{timeStr(t.endAt)}</b>{t.title}
                                    </span>)
                                    : <span className="sys-wempty">—</span>}
                            </div>
                        </div>)}
                    </div> : <>
                    <div className="sys-tabs">
                        {([['all', L.tabAll], ['up', L.tabUp], ['late', L.tabLate], ['done', L.tabDone]] as [Filter, string][]).map(([k, label]) => (
                            <button key={k} type="button" className={'sys-tab' + (filter === k ? ' on' : '')} onClick={() => setFilter(k)}>{label}</button>
                        ))}
                    </div>
                    <div className="sys-rows">
                        {rows.length === 0 && <div className="sys-empty">
                            <div className="sys-empty-t">{L.emptyTitle}</div>
                            <div className="sys-empty-a">{filter === 'all' ? L.emptyAll : L.emptyTab}</div>
                        </div>}
                        {rows.map(t => {
                            const toStart = t.startAt !== null && now < t.startAt;
                            const msLeft = toStart ? (t.startAt as number) - now : t.endAt - now;
                            // once the deadline has passed it stops counting down and just says how late it is
                            const lf = leftLabel(msLeft, lang, msLeft < 0);
                            const cd = lf.late ? L.lateWord + ' ' + lf.body : (toStart ? L.cdStart : L.cdEnd) + ' ' + lf.body;
                            return <div key={t.id} className={'sys-row' + (t.done ? ' done' : '') + (!t.done && t.endAt <= now ? ' late' : '')}>
                                <button type="button" className={'sys-check' + (t.done ? ' on' : '')} aria-label="done" onClick={() => complete(t.id)}>{t.done ? '✓' : ''}</button>
                                <div className="sys-rowmain">
                                    <div className="sys-rowtitle">{t.title}</div>
                                    {!t.done && t.endAt <= now ? <div className="sys-penline">
                                        <span className="sys-failword">{L.failedWord}</span>
                                        {pen ? <span className="sys-failnote">{pen}</span> : null}
                                        <span className="sys-penpts" dir="ltr">−{penaltyFor(t.rank)}</span>
                                    </div> : null}
                                    <div className="sys-rowmeta">
                                        {t.startAt !== null
                                            ? <span className="sys-times" dir="ltr"><span className="sys-time">{timeStr(t.startAt)}</span><span className="sys-arrow">→</span><span className="sys-time">{timeStr(t.endAt)}</span></span>
                                            : <span className="sys-time" dir="ltr">{timeStr(t.endAt)}</span>}
                                        <span>{dayLabel(t.endAt, lang)}</span>
                                        <span className={'sys-dot-sep' + (t.done ? ' ok' : lf.late ? ' late' : '')}>{t.done ? L.tabDone : cd}</span>
                                        <span className={'sys-rank r-' + t.rank}>{t.rank}</span>
                                        {t.seriesId ? <span className="sys-rep">{L.repTag}</span> : null}
                                    </div>
                                </div>
                                {confirmId === t.id
                                    ? <div className="sys-rowask">
                                        <button type="button" className="sys-mini danger" onClick={() => remove(t.id)}>{L.yes}</button>
                                        <button type="button" className="sys-mini" onClick={() => setConfirmId(null)}>{L.no}</button>
                                    </div>
                                    : <button type="button" className="sys-rowx" aria-label="delete" onClick={() => (t.seriesId ? setDelAsk(t) : setConfirmId(t.id))}>✕</button>}
                            </div>;
                        })}
                    </div>
                    </>}
                    <div className="sys-foot">
                        <button type="button" className="sys-btn" onClick={openForm}>+ {L.addQuest}</button>
                    </div>
                </>}
            </section>}

            {view === 'plan' && <section className="sys-win sys-win-plan">
                {head(L.planTitle, <button type="button" className="sys-winx" aria-label={L.planNow} onClick={jumpToday}>{L.planNow}</button>)}
                <div className="sys-body" ref={planBodyRef}>
                    {planWeek.map((d) => <div key={d.key} className={'sys-pday' + (d.isToday ? ' today' : '')} data-day={d.key}>
                        <div className="sys-pdayhead">
                            <span className="sys-pdayname">{lang === 'ar' ? WD_AR[d.wd] : WD_EN[d.wd]}</span>
                            <span className="sys-pdaydate">{d.day + ' ' + (lang === 'ar' ? PLAN_MONTHS_AR[d.month] : PLAN_MONTHS_EN[d.month])}</span>
                            {d.isToday ? <span className="sys-ptoday">{L.today}</span> : null}
                            <span className="sys-pcount">{planCount((planByDay[d.key] || []).length)}</span>
                        </div>
                        {(planByDay[d.key] || []).map((t) => <button key={t.id} type="button"
                            className={'sys-pslot' + (t.done ? ' done' : '') + (!t.done && t.endAt < now ? ' late' : '')}
                            onClick={() => { audio(); setPlanSlot(t); }}>
                            <span className="sys-ptime" dir="ltr">{t.startAt === null ? '—' : timeStr(t.startAt)}</span>
                            <span className="sys-parrow">→</span>
                            <span className="sys-ptime" dir="ltr">{timeStr(t.endAt)}</span>
                            <span className="sys-ptitle">{t.title}</span>
                            {t.alarm ? <span className="sys-pbell" aria-label={L.planAlarmLab}>⏰</span> : null}
                            {t.done ? <span className="sys-pdone">✓</span> : null}
                            <span className={'sys-prank prank-' + t.rank}>{t.rank}</span>
                        </button>)}
                        <button type="button" className="sys-padd" onClick={() => openPlanAdd(d.key)}>+ {L.planAdd}</button>
                    </div>)}
                </div>
            </section>}

            {view === 'alarm' && <section className="sys-win sys-win-alarm">
                {head(L.alarmTitle, <button type="button" className="sys-winx" aria-label={L.alarmNew} onClick={() => openAlarmForm()}>+</button>)}
                <div className="sys-body">
                    <div className={'sys-alnext' + (nextAlarm.alarm ? '' : ' off')}>
                        <span className="sys-alnextlab">{L.alarmNext}</span>
                        {nextAlarm.alarm
                            ? <>
                                <b className="sys-alnexttime" dir="ltr">{timeHM(nextAlarm.alarm.hour, nextAlarm.alarm.minute)}</b>
                                <span className="sys-alnextmeta">{alarmDaysText(nextAlarm.alarm)}{nextAlarm.alarm.label ? ' · ' + nextAlarm.alarm.label : ''}</span>
                                <span className="sys-alnextin">{L.alarmIn} <b dir="ltr">{untilText(nextAlarm.at - now)}</b></span>
                            </>
                            : <span className="sys-alnextmeta">{L.alarmNone}</span>}
                    </div>

                    {(() => {
                        const perm = alarmPerms.split('|');
                        const rows: React.ReactNode[] = [];
                        if (perm[0] !== '1') rows.push(<button key="exact" type="button" className="sys-alwarn" onClick={() => openPerm('exact')}>
                            <span>{L.alarmExactWarn}</span><b>{L.alarmOpenSet}</b></button>);
                        if (perm[1] !== '1') rows.push(<button key="full" type="button" className="sys-alwarn" onClick={() => openPerm('full')}>
                            <span>{L.alarmFullWarn}</span><b>{L.alarmOpenSet}</b></button>);
                        if (perm[2] === '0') rows.push(<button key="batt" type="button" className="sys-alwarn" onClick={() => openPerm('batt')}>
                            <span>{L.alarmBattWarn}</span><b>{L.alarmOpenSet}</b></button>);
                        return rows.length ? <div className="sys-alwarns">{rows}</div> : null;
                    })()}

                    {alarms.length === 0
                        ? <div className="sys-alempty">
                            <span className="sys-alemptybig">{L.alarmEmpty}</span>
                            <span className="sys-note">{L.alarmEmptyHint}</span>
                            <button type="button" className="sys-btn solid" onClick={() => openAlarmForm()}>+ {L.alarmNew}</button>
                        </div>
                        : <div className="sys-allist">
                            {alarms.slice().sort((x, y) => (x.hour * 60 + x.minute) - (y.hour * 60 + y.minute)).map((a) => <div key={a.id} className={'sys-alrow' + (a.enabled ? '' : ' off')}>
                                <button type="button" className="sys-alrowmain" onClick={() => openAlarmForm(a)}>
                                    <b className="sys-alrowtime" dir="ltr">{timeHM(a.hour, a.minute)}</b>
                                    <span className="sys-alrowmeta">{alarmDaysText(a)}{a.label ? ' · ' + a.label : ''}</span>
                                    {a.enabled && nextAlarmAt(a) ? <span className="sys-alrowin">{ringIn(nextAlarmAt(a))}</span> : null}
                                </button>
                                <button type="button" className={'sys-altog' + (a.enabled ? ' on' : '')} aria-label={L.alarmOn}
                                    onClick={() => { audio(); toggleAlarm(a); }}><i /></button>
                                <button type="button" className="sys-alx" aria-label={L.alarmDel} onClick={() => { audio(); removeAlarm(a.id); }}>✕</button>
                            </div>)}
                        </div>}

                </div>
            </section>}

            {view === 'settings' && <section className="sys-win sys-win-set">
                {corners}
                {head(codeOpen ? L.exportT : L.settings, codeOpen ? <button type="button" className="sys-winx" aria-label="close" onClick={() => setCodeOpen(false)}>✕</button> : undefined)}

                {codeOpen ? <div className="sys-body sys-formbody">
                    <label className="sys-field">
                        <span className="sys-lab">{L.exportT}</span>
                        <textarea className="sys-input sys-code" value={code} onChange={e => setCode(e.target.value)} rows={5} spellCheck={false} />
                    </label>
                    <div className="sys-err">{error}</div>
                    <div className="sys-btnrow">
                        <button type="button" className="sys-btn solid" onClick={copyCode}>{L.copy}</button>
                        <button type="button" className="sys-btn ghost" onClick={loadCode}>{L.load}</button>
                    </div>
                </div> : <div className="sys-body sys-setbody">
                    <div className="sys-setrow">
                        <span className="sys-lab">{L.nameLab}</span>
                        <input className="sys-input sys-input-sm" value={(profile && profile.name) || ''} maxLength={24} placeholder={L.noName}
                            onChange={e => setProfile({ name: e.target.value, createdAt: (profile && profile.createdAt) || Date.now() })} />
                    </div>
                    <div className="sys-setrow">
                        <span className="sys-lab">{L.langLab}</span>
                        <div className="sys-langs">
                            <button type="button" className={'sys-lang' + (lang === 'ar' ? ' on' : '')} onClick={() => setS({ lang: 'ar' })}>العربية</button>
                            <button type="button" className={'sys-lang' + (lang === 'en' ? ' on' : '')} onClick={() => setS({ lang: 'en' })}>English</button>
                        </div>
                    </div>
                    {([['notify', L.sNotify], ['sound', L.sSound], ['vibrate', L.sVibrate]] as [keyof Settings, string][]).map(([k, label]) => (
                        <div className="sys-setrow" key={k}>
                            <span className="sys-lab">{label}</span>
                            <button type="button" className={'sys-tgl' + (s[k] ? ' on' : '')} onClick={() => setS({ [k]: !s[k] } as Partial<Settings>)}>
                                <i /><span>{s[k] ? L.on : L.off}</span>
                            </button>
                        </div>
                    ))}
                    {notifState === 'off' ? <div className="sys-setrow sys-setcol">
                        <span className="sys-err">{L.notifOff}</span>
                        <button type="button" className="sys-mini" onClick={() => {
                            const b2 = (window as unknown as { AndroidBridge?: { openNotificationSettings?: () => void } }).AndroidBridge;
                            if (b2 && typeof b2.openNotificationSettings === 'function') b2.openNotificationSettings();
                        }}>{L.openNotif}</button>
                    </div> : null}
                    {canTest && schedInfo ? <div className="sys-setrow">
                        <span className="sys-lab">{L.schedLab}</span>
                        <b dir="ltr" className="sys-setval">{schedInfo === '0' ? L.schedNone : schedInfo}</b>
                    </div> : null}
                    {canTest ? <div className="sys-setrow">
                        <span className="sys-lab">{L.testRemindLab}</span>
                        <div className="sys-setbtns">
                            <button type="button" className="sys-mini" onClick={fireTest}>{L.testRemindBtn}</button>
                            {testLive ? <button type="button" className="sys-mini danger" onClick={stopTest}>{L.stopTest}</button> : null}
                        </div>
                    </div> : null}
                    {canTest && testAt ? <div className="sys-setrow sys-setcol">
                        <span className="sys-hint">{L.testRemindHint} {testLeft > 0 ? L.testRemindLeft + ' ' + Math.floor(testLeft / 60) + ':' + pad(testLeft % 60) : ''}</span>
                    </div> : null}
                    <div className="sys-setrow">
                        <span className="sys-lab">{L.backup}</span>
                        <div className="sys-setbtns">
                            <button type="button" className="sys-mini" onClick={openCode}>{L.exportT}</button>
                            <button type="button" className="sys-mini" onClick={() => { setCode(''); openCode(); }}>{L.importT}</button>
                        </div>
                    </div>
                    <div className="sys-setrow sys-setcol">
                        <span className="sys-lab">{L.penaltyLab}</span>
                        <input className="sys-input sys-input-pen" value={s.penalty[lang] || ''} maxLength={120} placeholder={L.penaltyPh}
                            onChange={e => setS({ penalty: { ...s.penalty, [lang]: e.target.value } })} />
                        <span className="sys-hint">{L.penaltyNote}</span>
                    </div>
                    <div className="sys-setrow sys-setcol">
                        <span className="sys-hint">{L.penaltyCostNote}</span>
                    </div>
                    <div className="sys-setrow sys-setcol">
                        <span className="sys-lab">{L.updLab}</span>
                        <div className="sys-updrow">
                            <span className="sys-hint">{L.updNow}</span>
                            <b dir="ltr" className="sys-setval">{BUILD}</b>
                        </div>
                        {updState === 'current' || updState === 'disabled' ? <span className="sys-hint">{L.updLatest}</span> : null}
                        {updState === 'checking' ? <span className="sys-hint">{L.updChecking}</span> : null}
                        {updState === 'downloading' ? <>
                            <div className="sys-updbar"><span style={{ width: Math.max(0, Math.min(100, updPct)) + '%' }} /></div>
                            <span className="sys-hint">{L.updDl} {Math.max(0, updPct)}%</span>
                        </> : null}
                        {updState === 'available' && upd ? <>
                            <span className="sys-setval" dir="ltr">{L.updNew} · SYQ-{upd.versionCode}</span>
                            {((lang === 'ar' ? upd.notesAr : upd.notesEn) || '').trim() ? <span className="sys-hint">{L.updNotes}: {(lang === 'ar' ? upd.notesAr : upd.notesEn) || ''}</span> : null}
                            {upd.size ? <span className="sys-hint">{L.updSize} {Math.round(upd.size / 1024)} {L.updKB}</span> : null}
                        </> : null}
                        {updState === 'ready' || updState === 'installing' ? <span className="sys-hint">{L.updReady}</span> : null}
                        {updState === 'permission' ? <span className="sys-hint">{L.updPerm}</span> : null}
                        {updState === 'failed' ? <span className="sys-hint">{L.updFail}</span> : null}
                        {updState === 'error' ? <span className="sys-hint">{L.updErr}</span> : null}
                        <div className="sys-setbtns">
                            {updState === 'available' ? <button type="button" className="sys-mini" onClick={updDownload}>{L.updBtn}</button> : null}
                            {updState === 'ready' ? <button type="button" className="sys-mini" onClick={updInstall}>{L.updInstall}</button> : null}
                            {updState === 'permission' ? <button type="button" className="sys-mini" onClick={updOpenSettings}>{L.updOpenSet}</button> : null}
                            {!updBusy && canUpdate ? <button type="button" className="sys-mini" onClick={() => updCheck(true)}>{L.updCheckNow}</button> : null}
                        </div>
                    </div>
                    <p className="sys-note">{L.buildLab} {BUILD} · {tasksSaved.ready ? L.noteSaved : L.noteUnsaved}</p>
                    <p className="sys-note warn">{L.noteAlarm}</p>
                    {tasksSaved.message ? <p className="sys-note">{tasksSaved.message}</p> : null}
                </div>}
            </section>}
        </main>

        {planForm ? <div className="sys-pickwrap">
            <div className="sys-pick sys-alsheet">
                <div className="sys-pickhead">{(planForm.id ? L.planEditT : L.planNew) + ' · ' + planDayName(planForm.dayKey)}</div>
                <input className="sys-input" value={planForm.title} maxLength={60} placeholder={L.phTitle}
                    onChange={(e) => setPlanForm((f) => (f ? { ...f, title: e.target.value } : f))} />
                <div className="sys-alsheetrow">
                    {timeField({
                        hhmm: planForm.start,
                        empty: !planForm.start,
                        onTime: (t) => setPlanForm((f) => (f ? { ...f, start: t } : f)),
                        icon: '⌚',
                    })}
                    <span className="sys-pto">→</span>
                    {timeField({
                        hhmm: planForm.end,
                        hint: L.endHint,
                        empty: !planForm.end,
                        onTime: (t) => setPlanForm((f) => (f ? { ...f, end: t } : f)),
                        icon: '⌛',
                    })}
                </div>
                <div className="sys-pickrow">
                    <span className="sys-picklab">{L.rank}</span>
                    <div className="sys-alchips">
                        {(['E', 'D', 'C', 'B', 'A', 'S'] as Rank[]).map((r) => <button key={r} type="button" className={'sys-chip' + (planForm.rank === r ? ' on' : '')}
                            onClick={() => setPlanForm((f) => (f ? { ...f, rank: r } : f))}>{r}</button>)}
                    </div>
                </div>
                <div className="sys-rule">{L.penaltyRule}</div>
                <div className="sys-live">{L.penaltyLive} <b>{penaltyFor(planForm.rank)}</b> {L.pointsWord}</div>
                {planForm.id ? null : <div className="sys-pickrow">
                    <span className="sys-picklab">{L.planRepeatOn} {(planDayName(planForm.dayKey).split(' · ')[0])}</span>
                    <button type="button" className={'sys-altog' + (planForm.repeat ? ' on' : '')} aria-label={L.planRepeatOn}
                        onClick={() => setPlanForm((f) => (f ? { ...f, repeat: !f.repeat } : f))}><i /></button>
                </div>}
                <p className="sys-note">{planForm.repeat && !planForm.id ? L.planRepeatNote : L.planOnceNote}</p>
                <div className="sys-pickrow">
                    <span className="sys-picklab">{L.planAlarmLab}</span>
                    <button type="button" className={'sys-altog' + (planForm.alarm ? ' on' : '')} aria-label={L.planAlarmLab}
                        onClick={() => setPlanForm((f) => (f ? { ...f, alarm: !f.alarm } : f))}><i /></button>
                </div>
                <p className="sys-note">{L.planAlarmNote}</p>
                {planErr ? <p className="sys-note warn">{planErr}</p> : null}
                <div className="sys-alactions">
                    <div className="sys-btnrow">
                        <button type="button" className="sys-btn solid" onClick={savePlan}>{L.planSave}</button>
                        <button type="button" className="sys-btn ghost" onClick={() => { setPlanForm(null); setPlanErr(''); }}>{L.cancel}</button>
                    </div>
                </div>
            </div>
        </div> : null}

        {planSlot ? <div className="sys-pickwrap">
            <div className="sys-pick sys-alsheet">
                <div className="sys-pickhead">{planSlot.title}</div>
                <div className="sys-pickrow">
                    <span className="sys-picklab" dir="ltr">{planSlot.startAt === null ? '' : timeStr(planSlot.startAt) + ' → '}{timeStr(planSlot.endAt)}</span>
                    <button type="button" className="sys-mini" onClick={() => openPlanEdit(planSlot)}>{L.planEditT}</button>
                </div>
                <div className="sys-pickrow sys-pcol">
                    <span className="sys-picklab">{L.planMove}</span>
                    <div className="sys-pwds">{planWeek.map((d) => <button key={d.key} type="button" className={'sys-pwd' + (d.key === (planSlot.forDay || ymd(new Date(planSlot.startAt === null ? planSlot.endAt : planSlot.startAt))) ? ' on' : '')}
                        onClick={() => moveSlot(planSlot, d.key)}>{lang === 'ar' ? WD_AR_SHORT[d.wd] : WD_EN_SHORT[d.wd]}</button>)}</div>
                </div>
                <div className="sys-pickrow sys-pcol">
                    <span className="sys-picklab">{L.planCopy}</span>
                    <div className="sys-pwds">{planWeek.map((d) => <button key={d.key} type="button" className="sys-pwd"
                        onClick={() => copySlot(planSlot, d.key)}>{lang === 'ar' ? WD_AR_SHORT[d.wd] : WD_EN_SHORT[d.wd]}</button>)}</div>
                </div>
                <div className="sys-alactions">
                    <div className="sys-btnrow">
                        <button type="button" className="sys-btn ghost" onClick={() => delSlot(planSlot)}>{L.planDel}</button>
                        <button type="button" className="sys-btn solid" onClick={() => setPlanSlot(null)}>{L.close}</button>
                    </div>
                </div>
            </div>
        </div> : null}

        {alarmForm ? <div className="sys-pickwrap">
            <div className="sys-pick sys-alsheet">
                <div className="sys-pickhead">{alarmForm.id ? L.alarmEdit : L.alarmNew}</div>
                <input className="sys-input" value={alarmForm.label} maxLength={40} placeholder={L.alarmLabelPh}
                    onChange={(e) => setAlarmForm((f) => (f ? { ...f, label: e.target.value } : f))} />

                <div className="sys-alsheetrow">
                    {timeField({
                        hhmm: pad(alarmForm.h) + ':' + pad(alarmForm.mi),
                        onTime: (t) => {
                            const q = t.split(':');
                            const h = Number(q[0]) || 0;
                            const mi = Number(q[1]) || 0;
                            setAlarmForm((f) => (f ? { ...f, h, mi } : f));
                        },
                        icon: '⌚',
                    })}
                </div>

                <div className="sys-pickrow"><span className="sys-picklab">{L.alarmDaysLab}</span>
                    <div className="sys-alwds">
                        {WEEK_ORDER.map((wd) => <button key={wd} type="button" className={'sys-alwd' + (alarmForm.days.indexOf(wd) >= 0 ? ' on' : '')}
                            onClick={() => setAlarmForm((f) => (f ? { ...f, days: f.days.indexOf(wd) >= 0 ? f.days.filter((x) => x !== wd) : f.days.concat([wd]).sort() } : f))}>
                            {lang === 'ar' ? WD_AR_SHORT[wd] : WD_EN_SHORT[wd]}
                        </button>)}
                    </div>
                </div>

                <label className="sys-alonce">
                    <input type="checkbox" checked={alarmForm.once} onChange={(e) => setAlarmForm((f) => (f ? { ...f, once: e.target.checked } : f))} />
                    <span>{L.alarmOnceLab}</span>
                </label>

                <div className="sys-alsetrow">
                    <button type="button" className="sys-setbtn" onClick={() => setAlarmForm((f) => (f ? { ...f, ringMin: nextOf(MINS, f.ringMin) } : f))}>
                        <span>{L.alarmRingLab}</span><b>{alarmForm.ringMin} {L.alarmMinShort}</b>
                    </button>
                    <button type="button" className="sys-setbtn" onClick={() => setAlarmForm((f) => (f ? { ...f, snoozeMin: nextOf(MINS, f.snoozeMin) } : f))}>
                        <span>{L.alarmSnoozeLab}</span><b>{alarmForm.snoozeMin} {L.alarmMinShort}</b>
                    </button>
                </div>

                <div className="sys-altonerow">
                    <button type="button" className="sys-altonerow-b" onClick={() => setToneSheet(true)}>
                        <span className="sys-picklab">{L.alarmToneLab}</span>
                        <b>{toneLabel(alarmForm.tone)}</b>
                        <i>›</i>
                    </button>
                    <button type="button" className={'sys-playb' + (alarmPreview === alarmForm.tone ? ' on' : '')} aria-label={alarmPreview === alarmForm.tone ? L.alarmStopPreview : L.alarmPreview}
                        onClick={() => (alarmPreview === alarmForm.tone ? stopTone() : previewTone(alarmForm.tone))}>
                        {alarmPreview === alarmForm.tone ? '■' : '▶'}
                    </button>
                </div>

                <div className="sys-pickrow">
                    <span className="sys-picklab">{L.alarmDndLab}</span>
                    <button type="button" className={'sys-altog' + (alarmDnd ? ' on' : '')} aria-label={L.alarmDndLab} onClick={() => setDnd(!alarmDnd)}><i /></button>
                </div>
                <p className="sys-note">{alarmDnd && !alarmDndOk ? L.alarmDndNeed : L.alarmDndNote}</p>

                {alarmErr ? <p className="sys-note warn">{alarmErr}</p> : null}

                <div className="sys-alactions">
                    <div className="sys-btnrow">
                        <button type="button" className="sys-btn solid" onClick={saveAlarm}>{L.alarmSave}</button>
                        <button type="button" className="sys-btn ghost" onClick={() => { stopTone(); setAlarmForm(null); setAlarmErr(''); }}>{L.cancel}</button>
                    </div>
                    {alarmForm.id ? <div className="sys-btnrow">
                        <button type="button" className="sys-btn ghost" onClick={() => { const id = alarmForm.id as string; stopTone(); removeAlarm(id); setAlarmForm(null); }}>{L.alarmDel}</button>
                    </div> : null}
                </div>
            </div>
        </div> : null}

        {rankWin ? <div className="sys-pickwrap">
            <div className={'sys-pick sys-rankwin ' + (rankWin.up ? 'up' : 'down')}>
                <div className="sys-pickhead">{rankWin.up ? L.rankUpT : L.rankDownT}</div>
                <div className="sys-rankflow" dir="ltr">
                    <span className={'prank prank-' + rankWin.from}>{rankWin.from}</span>
                    <i>→</i>
                    <span className={'prank prank-' + rankWin.to}>{rankWin.to}</span>
                </div>
                <div className="sys-pickq">{rankWin.up ? L.rankUpBody : L.rankDownBody}</div>
                <div className="sys-rankmeta">{L.rankLevelNow} <b dir="ltr">{level}</b></div>
                <div className="sys-btnrow">
                    <button type="button" className="sys-btn solid" onClick={() => setRankWin(null)}>{L.close}</button>
                </div>
            </div>
        </div> : null}

        {toneSheet && alarmForm ? <div className="sys-pickwrap">
            <div className="sys-pick">
                <div className="sys-pickhead">{L.alarmToneLab}</div>
                <div className="sys-altlist">
                    <div className={'sys-altone' + (alarmForm.tone === 'system' ? ' on' : '')}>
                        <button type="button" className="sys-altoneb" onClick={() => { setAlarmForm((f) => (f ? { ...f, tone: 'system' } : f)); setToneSheet(false); }}>
                            <i className={'sys-rad' + (alarmForm.tone === 'system' ? ' on' : '')} />
                            <span>{L.alarmToneDefault}</span>
                        </button>
                        <button type="button" className={'sys-playb' + (alarmPreview === 'system' ? ' on' : '')} aria-label={alarmPreview === 'system' ? L.alarmStopPreview : L.alarmPreview}
                            onClick={() => (alarmPreview === 'system' ? stopTone() : previewTone('system'))}>
                            {alarmPreview === 'system' ? '■' : '▶'}
                        </button>
                    </div>
                    {toneLib.map((t) => <div key={t.id} className={'sys-altone' + (alarmForm.tone === t.id ? ' on' : '')}>
                        <button type="button" className="sys-altoneb" onClick={() => { setAlarmForm((f) => (f ? { ...f, tone: t.id } : f)); setToneSheet(false); }}>
                            <i className={'sys-rad' + (alarmForm.tone === t.id ? ' on' : '')} />
                            <span>{t.name}{t.missing ? ' · ' + L.alarmToneMissing : ''}</span>
                        </button>
                        <button type="button" className={'sys-playb' + (alarmPreview === t.id ? ' on' : '')} aria-label={alarmPreview === t.id ? L.alarmStopPreview : L.alarmPreview}
                            onClick={() => (alarmPreview === t.id ? stopTone() : previewTone(t.id))}>
                            {alarmPreview === t.id ? '■' : '▶'}
                        </button>
                        <button type="button" className="sys-mini danger" onClick={() => dropTone(t.id)}>{L.alarmToneClear}</button>
                    </div>)}
                    <div className="sys-altone wide">
                        <button type="button" className="sys-altoneb" onClick={addToneFile}>
                            <span>+ {L.alarmToneAdd}</span>
                        </button>
                    </div>
                </div>
                {toneLib.length === 0 ? <p className="sys-note">{L.alarmToneEmpty}</p> : null}
                <div className="sys-btnrow" style={{ marginTop: 10 }}>
                    <button type="button" className="sys-btn ghost" onClick={() => { stopTone(); setToneSheet(false); }}>{L.toneDone}</button>
                </div>
            </div>
        </div> : null}

        {delAsk ? <div className="sys-pickwrap">
            <div className="sys-pick">
                <div className="sys-pickhead">{L.delTitle}</div>
                <div className="sys-pickq">{delAsk.title}</div>
                <div className="sys-btnrow">
                    <button type="button" className="sys-btn solid" onClick={() => removeOneDay(delAsk)}>{L.thisDay}</button>
                </div>
                <div className="sys-btnrow" style={{ marginTop: 8 }}>
                    <button type="button" className="sys-btn ghost" onClick={() => removeSeries(delAsk.seriesId as string)}>{L.wholeSeries}</button>
                </div>
                <div className="sys-btnrow" style={{ marginTop: 8 }}>
                    <button type="button" className="sys-btn ghost" onClick={() => setDelAsk(null)}>{L.cancel}</button>
                </div>
            </div>
        </div> : null}

        {wheel ? <div className="sys-wheelwrap">
            <div className="sys-wheel">
                <div className="sys-wheelhead">{L.timePick}</div>
                <div className="sys-wheelbody" dir="ltr">
                    <div className="sys-wheelcol ampm" ref={wheelA} onScroll={() => wheelScroll('a')}>
                        <div className="sys-wheelpad" />
                        {['ص', 'م'].map((t, i) => <div key={t} className={'sys-wheelitem ampm' + ((wheel.h >= 12 ? 1 : 0) === i ? ' on' : '')}>{t}</div>)}
                        <div className="sys-wheelpad" />
                    </div>
                    <div className="sys-wheelcol" ref={wheelH} onScroll={() => wheelScroll('h')}>
                        <div className="sys-wheelpad" />
                        {Array.from({ length: 12 }, (_, i) => i + 1).map((hh) => <div key={hh} className={'sys-wheelitem' + ((((wheel.h % 12) || 12)) === hh ? ' on' : '')}>{pad(hh)}</div>)}
                        <div className="sys-wheelpad" />
                    </div>
                    <div className="sys-wheelcol" ref={wheelM} onScroll={() => wheelScroll('m')}>
                        <div className="sys-wheelpad" />
                        {Array.from({ length: 60 }, (_, i) => <div key={i} className={'sys-wheelitem' + (wheel.m === i ? ' on' : '')}>{pad(i)}</div>)}
                        <div className="sys-wheelpad" />
                    </div>
                    <div className="sys-wheelband" />
                </div>
                <div className="sys-wheelread" dir="ltr">{timeHM(wheel.h, wheel.m)}</div>
                <div className="sys-btnrow">
                    <button type="button" className="sys-btn solid" onClick={() => { wheel.onTime(pad(wheel.h) + ':' + pad(wheel.m)); setWheel(null); }}>{L.timeOk}</button>
                    <button type="button" className="sys-btn ghost" onClick={() => setWheel(null)}>{L.cancel}</button>
                </div>
            </div>
        </div> : null}

        <nav className="sys-nav">
            {([['status', L.status], ['quests', L.quests], ['plan', L.planTitle], ['alarm', L.alarmTitle], ['settings', L.settings]] as [View, string][]).map(([k, label]) => (
                <button key={k} type="button" className={'sys-navb' + (view === k ? ' on' : '')}
                    onClick={() => { setView(k); setForm(false); setCodeOpen(false); if (k !== 'quests') setAlarmId(null); }}>
                    <span className="sys-navt">{label}</span>
                    {k === 'quests' && active.length > 0 ? <span className="sys-navn">{active.length}</span> : null}
                </button>
            ))}
        </nav>

        {toast ? <div className="sys-toast">{toast}</div> : null}
        <div className="sys-bezel b" />
    </div>;
}
