import { useEffect, useReducer, useState } from 'react';
import { BellIcon, BellOffIcon, CheckCircle2Icon } from 'lucide-react';
import { useSoftphone } from 'sipkit-react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { useT } from '@/i18n/context';

/** The part of `browserNotificationsPlugin`'s API the settings row uses (duck-typed). */
interface CallAlertsApi {
  readonly supported: boolean;
  readonly permission: NotificationPermission | 'unsupported';
  readonly actionsSupported?: boolean;
  ready?(): Promise<void>;
  requestPermission(): Promise<NotificationPermission | 'unsupported'>;
  test?(text?: { title?: string; body?: string }): Promise<boolean>;
}

const isAlertsApi = (v: unknown): v is CallAlertsApi =>
  Boolean(v && typeof (v as CallAlertsApi).requestPermission === 'function');

const isMac = () => typeof navigator !== 'undefined' && /Mac OS X|Macintosh/i.test(navigator.userAgent);

/**
 * Settings → Calls → Call alerts: system notifications for incoming calls (with Answer /
 * Decline where the browser supports buttons). Shown when `browserNotificationsPlugin` is installed.
 */
export function CallAlertsSettings() {
  const api = useSoftphone();
  const t = useT();
  const plugin = api.plugin<unknown>('browser-notifications');
  const alerts = isAlertsApi(plugin) ? plugin : undefined;
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  const [tested, setTested] = useState<'sent' | 'failed' | null>(null);

  useEffect(() => {
    void alerts?.ready?.().then(refresh, () => undefined);
  }, [alerts]);

  if (!alerts?.supported) return null;
  const { permission } = alerts;

  const enable = async () => {
    await alerts.requestPermission().catch(() => undefined);
    refresh();
  };
  const test = async () => {
    const ok = await alerts.test?.({ title: t('alerts.testTitle'), body: t('alerts.testBody') }).catch(() => false);
    setTested(ok ? 'sent' : 'failed');
  };

  return (
    <div className="grid gap-1.5" data-testid="call-alerts" data-permission={permission}>
      <Label>{t('alerts.title')}</Label>
      {permission === 'granted' ? (
        <>
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <CheckCircle2Icon aria-hidden className="size-3.5 text-emerald-600 dark:text-emerald-400" />
            {alerts.actionsSupported ? t('alerts.onWithButtons') : t('alerts.onClickToAnswer')}
          </p>
          {alerts.test && (
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" onClick={() => void test()}>
                <BellIcon aria-hidden /> {t('alerts.test')}
              </Button>
              <span role="status" className="text-xs text-muted-foreground">
                {tested === 'sent' ? t('alerts.testSent') : tested === 'failed' ? t('alerts.testFailed') : ''}
              </span>
            </div>
          )}
          {isMac() && <p className="text-xs text-muted-foreground">{t('alerts.macTip')}</p>}
        </>
      ) : permission === 'denied' ? (
        <p role="status" className="flex items-start gap-1.5 text-xs text-amber-900 dark:text-amber-200">
          <BellOffIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          {t('alerts.blocked')}
        </p>
      ) : (
        <>
          <Button variant="outline" size="sm" className="justify-self-start" onClick={() => void enable()}>
            <BellIcon aria-hidden /> {t('alerts.enable')}
          </Button>
          <p className="text-xs text-muted-foreground">{t('alerts.description')}</p>
        </>
      )}
    </div>
  );
}
