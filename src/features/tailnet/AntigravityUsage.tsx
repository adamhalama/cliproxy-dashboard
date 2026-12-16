import type { Account, AntigravityUsageWindow } from './types';
import styles from './ClaudeUsage.module.scss';

const percent = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });

function dateLabel(value: string | null): string | null {
  if (!value || !Number.isFinite(Date.parse(value))) return null;
  return new Date(value).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function UsageBar({ label, used }: { label: string; used: number }) {
  return (
    <div
      className={`${styles.track} ${used >= 85 ? styles.highUsage : ''}`}
      role="meter"
      aria-label={`${label} used`}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.max(0, Math.min(100, used))}
      aria-valuetext={`${percent.format(used)}% used`}
    >
      <span style={{ width: `${Math.max(0, Math.min(100, used))}%` }} />
    </div>
  );
}

function GroupWindow({
  groupLabel,
  window,
  now,
}: {
  groupLabel: string;
  window: AntigravityUsageWindow;
  now: number;
}) {
  const used = window.usedPercent;
  const reset = dateLabel(window.resetAt);
  const resetPassed = reset !== null && Date.parse(window.resetAt!) <= now;

  return (
    <div className={styles.window}>
      <div className={styles.windowHeading}>
        <h4>
          {groupLabel} · {window.kind === 'five_hour' ? '5-hour limit' : window.kind === 'weekly' ? 'Weekly limit' : window.label}
        </h4>
        <strong>
          {used === null ? 'Percentage not reported' : `${percent.format(used)}% used`}
        </strong>
      </div>
      {used !== null && <UsageBar label={`${groupLabel} ${window.label}`} used={used} />}
      <div className={styles.windowMeta}>
        {used !== null && <span>{percent.format(Math.max(0, 100 - used))}% remaining</span>}
        {window.periodHours !== null && (
          <span>{percent.format(window.periodHours)}-hour window</span>
        )}
      </div>
      <p className={resetPassed ? styles.warning : styles.reset}>
        {reset ? (
          <>
            {resetPassed ? 'Reset passed' : 'Resets'}{' '}
            <time dateTime={window.resetAt!}>{reset}</time>
            {resetPassed && '; awaiting update'}
          </>
        ) : (
          'Reset time not reported'
        )}
      </p>
    </div>
  );
}

export function AntigravityUsage({ account, now }: { account: Account; now: number }) {
  const usage = account.antigravityUsage;
  const checked = dateLabel(usage?.checkedAt ?? null);
  const stale =
    usage?.checkedAt && checked !== null && now - Date.parse(usage.checkedAt) > 10 * 60 * 1000;

  return (
    <section
      className={styles.usage}
      aria-label={`Gemini quota pools for ${account.alias || account.maskedIdentity}`}
    >
      <header className={styles.heading}>
        <h3>Gemini &amp; Antigravity quota pools</h3>
        {usage && (
          <span>
            {usage.tierName ? `${usage.tierName} · ` : ''}
            {checked ? (
              <>
                Checked <time dateTime={usage.checkedAt!}>{checked}</time>
              </>
            ) : (
              'Observation time unavailable'
            )}
          </span>
        )}
      </header>
      {!usage ? (
        <p className={styles.empty}>
          Detailed quota pools are not available from the server collector yet.
        </p>
      ) : (
        <>
          {usage.status === 'error' ? (
            <p className={styles.warning}>
              Saved observation; the latest Gemini check failed ({usage.error || 'error'}). Usage
              may be out of date.
            </p>
          ) : stale ? (
            <p className={styles.warning}>Stale observation; the latest usage check is overdue.</p>
          ) : null}
          {usage.groups.length ? (
            <div className={styles.windows}>
              {usage.groups.flatMap((group) =>
                group.windows.map((window) => (
                  <GroupWindow
                    key={`${group.id}-${window.id}`}
                    groupLabel={group.label}
                    window={window}
                    now={now}
                  />
                ))
              )}
            </div>
          ) : (
            <p className={styles.empty}>No quota pools reported.</p>
          )}
        </>
      )}
    </section>
  );
}
