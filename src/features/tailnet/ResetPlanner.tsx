import { useEffect, useState } from 'react';
import { copyToClipboard } from '@/utils/clipboard';
import { formatResetExpiry } from './resetExpiry';
import { calendarUrl, resetUsable, safeLink } from './resetPlans';
import type { PlannedReset, ResetPlanner } from './types';
import styles from './ResetPlanner.module.scss';

/** How the page lets a reset be used now; absent or read-only hides the button. */
export type ResetUseControl = {
  readOnly: boolean;
  /** `provider:target` of the reset being used, if any. */
  pending: string | null;
  onUse: (entry: PlannedReset) => void;
};

const providerNames = { codex: 'Codex', claude: 'Claude' };
const stateBadges: Partial<Record<PlannedReset['state'], string>> = {
  used: 'Used',
  expired: 'Expired',
  failed: 'Failed',
};

function localTime(value: string) {
  return <time dateTime={value}>{formatResetExpiry(Date.parse(value))}</time>;
}

/** Auto-use time, planner note, state badge, and the "Use now" button for one reset. */
export function ResetPlan({
  entry,
  control,
  label,
}: {
  entry: PlannedReset;
  control?: ResetUseControl;
  /** Accessible name of the reset this plan belongs to. */
  label: string;
}) {
  const usable = resetUsable(entry);
  const key = `${entry.provider}:${entry.useTarget}`;
  const badge = stateBadges[entry.state];
  return (
    <div className={styles.plan}>
      {badge && (
        <span className={entry.state === 'failed' ? styles.badgeWarning : styles.badge}>
          {badge}
        </span>
      )}
      {(entry.state === 'waiting' || entry.state === 'due') && (
        <span>Used automatically from {localTime(entry.autoUseFrom)} if still unused</span>
      )}
      {entry.note && <span className={styles.note}>{entry.note}</span>}
      {usable && control && !control.readOnly && (
        <button
          type="button"
          className={styles.useButton}
          disabled={control.pending !== null}
          aria-busy={control.pending === key}
          aria-label={`Use ${label} now`}
          onClick={() => control.onUse(entry)}
        >
          {control.pending === key ? 'Using…' : 'Use now'}
        </button>
      )}
    </div>
  );
}

export function ResetPlannerPanel({
  planner,
  dashboardUrl,
}: {
  planner: ResetPlanner | null;
  dashboardUrl: string;
}) {
  const feed = calendarUrl(dashboardUrl);
  const [copyStatus, setCopyStatus] = useState('');
  useEffect(() => {
    if (!copyStatus) return;
    const timer = window.setTimeout(() => setCopyStatus(''), 3000);
    return () => clearTimeout(timer);
  }, [copyStatus]);
  return (
    <section className={styles.panel} aria-labelledby="reset-planner-heading">
      <header className={styles.heading}>
        <h2 id="reset-planner-heading">Reset planner</h2>
        {planner && <span>Checked {localTime(planner.checkedAt)}</span>}
      </header>
      {!planner ? (
        <p className={styles.warning}>The latest reset planner report was missing or unreadable.</p>
      ) : (
        <>
          {planner.calendarAvailable && feed ? (
            <div className={styles.calendar}>
              <div className={styles.links}>
                <code>{feed}</code>
                <button
                  type="button"
                  className={styles.useButton}
                  onClick={async () =>
                    setCopyStatus(
                      (await copyToClipboard(feed)) ? 'Copied' : 'Select and copy the URL manually.'
                    )
                  }
                >
                  Copy URL
                </button>
                <a href={feed} download="resets.ics">
                  Download .ics
                </a>
                <span role="status">{copyStatus}</span>
              </div>
              <p>
                Paste in Calendar → File → New Calendar Subscription. Choose On My Mac and keep
                Tailscale on.
              </p>
            </div>
          ) : null}
          <div className={styles.facts}>
            {(!planner.calendarAvailable || !feed) && <span>Calendar not available yet</span>}
            <span>Phone push {planner.pushConfigured ? 'configured' : 'not configured'}</span>
            <span>Last-chance window {planner.lastChanceHours} h before expiry</span>
          </div>
          <div className={styles.columns}>
            <div>
              <h3>Recent events</h3>
              {planner.events.length ? (
                <ul className={styles.list}>
                  {planner.events.slice(0, 5).map((event, index) => (
                    <li key={`${event.at}-${index}`}>
                      {localTime(event.at)}
                      <span className={styles.provider}>{providerNames[event.provider]}</span>
                      <span>{event.message}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className={styles.empty}>No planner events yet.</p>
              )}
            </div>
            <div>
              <h3>Reset news</h3>
              {planner.news.length ? (
                <ul className={styles.list}>
                  {planner.news.slice(0, 5).map((item, index) => {
                    const link = safeLink(item.url);
                    return (
                      <li key={`${item.publishedAt}-${index}`}>
                        {localTime(item.publishedAt)}
                        <span className={styles.provider}>{providerNames[item.provider]}</span>
                        {link ? (
                          <a href={link} target="_blank" rel="noopener noreferrer">
                            {item.title}
                          </a>
                        ) : (
                          <span>{item.title}</span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className={styles.empty}>No reset news.</p>
              )}
            </div>
          </div>
        </>
      )}
    </section>
  );
}
