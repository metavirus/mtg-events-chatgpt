"""Small regression checks for app-facing automation outcome reporting."""

from refresh_daily_agent_status import discord_status_override_sql


partial_sql = discord_status_override_sql(
    {
        "outcome": "partial_success",
        "selectedCount": 27,
        "verifiedRouteCount": 26,
        "historyGapCount": 1,
        "surfaceWriteAttempted": 3,
        "surfaceWriteSucceeded": 2,
        "failedWriteCount": 1,
    }
)
assert "partial_success" in partial_sql
assert "Discord verified 26 of 27 routes" in partial_sql
assert "2 of 3 entity updates were saved" in partial_sql
assert "1 write(s) failed" in partial_sql
assert "outside the sampled window" in partial_sql

success_sql = discord_status_override_sql(
    {
        "outcome": "success",
        "selectedCount": 27,
        "surfaceWriteAttempted": 3,
        "surfaceWriteSucceeded": 3,
        "failedWriteCount": 0,
    }
)
assert "all 3 entity updates were saved" in success_sql
receipt_sql = discord_status_override_sql({
    "outcome": "partial_success",
    "calendar": {"occurrences": [{"occurrenceId":"one","created":False}, {"occurrenceId":"two","created":False}]},
    "reviewedCalendar": {"unmatched":1,"occurrences":[{"occurrenceId":"one","created":True}]}
})
assert "1 new, 1 already listed" in receipt_sql
assert "need a matching channel" in receipt_sql

print("Daily-agent status reporting tests passed.")
