import ResetPasswordPage from '@/screens/reset-password';

// Deliberately not wrapped in GuestPage: a reset link often arrives on a browser
// that is already signed in, and a guest-only guard would bounce that visitor to
// the dashboard and silently skip the reset.
export default function ResetPasswordRoute() {
  return <ResetPasswordPage />;
}
