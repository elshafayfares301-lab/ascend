package com.fares.systemquests;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Re-arms every pending reminder after a phone restart or an app update. */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent.getAction();
        if (Intent.ACTION_BOOT_COMPLETED.equals(action)
                || "android.intent.action.QUICKBOOT_POWERON".equals(action)
                || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
            ReminderScheduler.rescheduleAll(context);
            // the wake-up alarms are re-armed the same way: an update or a restart must not lose one
            AlarmScheduler.rescheduleAll(context);
        AlarmScheduler.rescheduleSlots(context);
        }
    }
}
