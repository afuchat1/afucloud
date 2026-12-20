import { useEffect, useState } from 'react';
import { Link } from '@/lib/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { AlertCircle, CheckCircle2 } from 'lucide-react';
import { AuthHeader } from '@/components/auth-header';
import { TurnstileWidget } from '@/components/turnstile-widget';
import { dashboardSessionRequest } from '@/lib/auth-session';

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileResetSignal, setTurnstileResetSignal] = useState(0);
  const [loginHref, setLoginHref] = useState('/login');

  useEffect(() => {
    const intent = new URLSearchParams(window.location.search).get('intent');
    setLoginHref(intent ? `/login?intent=${encodeURIComponent(intent)}` : '/login');
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!turnstileToken) {
      setError('Complete the human verification before continuing.');
      return;
    }

    setIsSubmitting(true);
    setError(null);
    try {
      const result = await dashboardSessionRequest<{ message?: string }>('forgot-password', {
        method: 'POST',
        body: JSON.stringify({ email, turnstileToken }),
      });
      setSent(result?.message ?? 'If an AfuCloud account uses that address, a reset link is on its way.');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not send a reset email right now.');
    } finally {
      setIsSubmitting(false);
      setTurnstileToken(null);
      setTurnstileResetSignal((signal) => signal + 1);
    }
  };

  return (
    <div className="min-h-[100dvh] flex flex-col lg:flex-row">
      {/* Left side - Branding */}
      <div className="hidden lg:flex lg:w-1/2 bg-primary p-12 flex-col justify-center">
        <div className="space-y-4 max-w-md">
          <h2 className="text-3xl font-semibold text-primary-foreground">
            Image delivery for developers
          </h2>
          <p className="text-base text-primary-foreground/80">
            Upload, manage, and deliver images through one API.
          </p>
        </div>
      </div>

      {/* Right side - Form */}
      <div className="flex-1 flex items-center justify-center p-6 bg-background">
        <div className="w-full max-w-sm space-y-6">
          <AuthHeader />
          <div className="space-y-2 text-center lg:text-left">
            <h1 className="text-2xl font-semibold tracking-tight">Reset your password</h1>
            <p className="text-sm text-muted-foreground">
              Enter the email you use for AfuCloud and we'll send you a reset link
            </p>
          </div>

          {sent ? (
            <div className="space-y-4">
              <div className="flex items-start gap-2 rounded-lg border border-primary/20 bg-primary/5 p-3 text-sm text-foreground" role="status">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                <span data-testid="text-reset-sent">{sent}</span>
              </div>
              <p className="text-sm text-muted-foreground">
                The link can be used once and expires in 60 minutes.
              </p>
              <Button asChild className="w-full">
                <Link href={loginHref}>Back to sign in</Link>
              </Button>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="email">Email</Label>
                <Input
                  id="email"
                  type="email"
                  autoComplete="email"
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder="you@company.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  disabled={isSubmitting}
                  data-testid="input-email"
                />
              </div>

              <TurnstileWidget
                action="afu_reset"
                onToken={setTurnstileToken}
                resetSignal={turnstileResetSignal}
              />

              {error && (
                <div className="flex items-start gap-2 rounded-lg border border-destructive/20 bg-destructive/5 p-3 text-sm text-destructive" role="alert">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{error}</span>
                </div>
              )}

              <Button
                type="submit"
                className="w-full"
                disabled={isSubmitting || !turnstileToken}
                data-testid="button-submit"
              >
                {isSubmitting ? 'Sending link...' : 'Send reset link'}
              </Button>
            </form>
          )}

          <div className="text-center text-sm">
            <span className="text-muted-foreground">Remembered it? </span>
            <Link href={loginHref} className="font-medium text-primary hover:underline" data-testid="link-login">
              Sign in
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
