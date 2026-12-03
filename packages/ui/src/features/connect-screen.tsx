import { useState, type ReactNode } from 'react';
import { Loader2Icon, PlugZapIcon, ShieldAlertIcon, WifiOffIcon } from 'lucide-react';
import { useRegistration, useSoftphone } from 'sipkit-react';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n/context';
import { cn } from '@/lib/utils';

export interface ConnectScreenProps {
  className?: string;
  footer?: ReactNode;
}

/**
 * Shown instead of the login form when the host app supplies the credentials
 * (`showLogin={false}`): the connection state, why it failed, and a Connect button.
 * It never asks for a username or password.
 */
export function ConnectScreen({ className, footer }: ConnectScreenProps) {
  const api = useSoftphone();
  const reg = useRegistration();
  const i18n = useI18n();
  const { t } = i18n;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const connecting = busy || reg.isPending;
  // 'failed': the server answered (wrong password, 403…). 'unregistered' with a reason: the
  // transport could not be opened (server down, network, certificate); the core keeps retrying.
  const failure = connecting
    ? null
    : (error ??
      (reg.state === 'failed'
        ? i18n.registrationFailure(reg.reason, reg.code)
        : reg.state === 'unregistered' && reg.reason
          ? t('connect.unreachable')
          : null));
  const configured = Boolean(api.config.username) && api.config.websocketUrls.length > 0;

  async function connect() {
    setError(null);
    setBusy(true);
    try {
      await api.register();
    } catch (err) {
      setError(i18n.error(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      aria-label={t('connect.label')}
      aria-busy={connecting || undefined}
      className={cn('flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center', className)}
    >
      <div
        aria-hidden
        className={cn(
          'grid size-14 place-items-center rounded-full',
          failure ? 'bg-destructive/10 text-destructive' : 'bg-muted text-muted-foreground',
        )}
      >
        {connecting ? <Loader2Icon className="size-7 animate-spin" /> : <WifiOffIcon className="size-7" />}
      </div>
      <div className="space-y-1">
        <h2 className="text-base font-semibold tracking-tight">
          {connecting ? t('connect.connectingTitle') : t('connect.title')}
        </h2>
        <p className="text-sm text-muted-foreground">
          {connecting
            ? t('connect.connectingSubtitle')
            : configured
              ? t('connect.subtitle')
              : t('connect.notConfigured')}
        </p>
      </div>

      {failure && (
        <div
          role="alert"
          className="flex max-w-xs items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-start text-sm text-destructive"
        >
          <ShieldAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>{failure}</span>
        </div>
      )}

      {configured && (
        <Button type="button" onClick={() => void connect()} disabled={connecting} className="min-w-36">
          {connecting ? <Loader2Icon className="animate-spin" aria-hidden /> : <PlugZapIcon aria-hidden />}
          {connecting ? t('connect.connecting') : t('connect.button')}
        </Button>
      )}
      {footer}
    </section>
  );
}
