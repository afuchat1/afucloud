import type { GetServerSideProps } from 'next';
import ResetPasswordPage from '@/screens/reset-password';

// Rendered per request: the screen reads the reset token from the URL, which is
// not available during static prerender.
//
// Deliberately not wrapped in GuestPage: a reset link often arrives on a browser
// that is already signed in, and a guest-only guard would bounce that visitor to
// the dashboard and silently skip the reset.
export const getServerSideProps: GetServerSideProps = async () => ({ props: {} });

export default function ResetPasswordRoute() {
  return <ResetPasswordPage />;
}
