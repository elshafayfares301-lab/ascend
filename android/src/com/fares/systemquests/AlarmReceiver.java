package com.fares.systemquests;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

/** An alarm reached its time: start the ringing service and put the next ring on the queue. */
public class AlarmReceiver extends BroadcastReceiver {

    static final String ACTION_FIRE = "com.fares.systemquests.ALARM_FIRE";

    @Override
    public void onReceive(Context context, Intent intent) {
        String id = intent.getStringExtra("id");
        if (id == null) return;
        String label = intent.getStringExtra("label");
        if (label == null) label = "";
        int ring = intent.getIntExtra("ring", 5);
        int snooze = intent.getIntExtra("snooze", 5);
        String tone = intent.getStringExtra("tone");
        if (tone == null) tone = "t1";

        // the occurrence is spent the instant it fires: nothing may arm it again
        long at = intent.getLongExtra("at", 0L);
        if (at <= 0) at = System.currentTimeMillis();
        AlarmStore.setLastFired(context, id, at);

        Intent svc = new Intent(context, AlarmService.class);
        svc.setAction(AlarmService.ACTION_RING);
        svc.putExtra("id", id);
        svc.putExtra("label", label);
        svc.putExtra("ring", ring);
        svc.putExtra("snooze", snooze);
        svc.putExtra("tone", tone);
        if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(svc);
        else context.startService(svc);

        // a repeating alarm comes back next time it is due; a snooze ring is not part of the schedule
        if (!id.startsWith("snooze:")) AlarmScheduler.rescheduleAll(context);
    }
}
