import type { GetServerSideProps } from 'next';
import ForgotPasswordPage from '@/screens/forgot-password';
import { GuestPage } from '@/components/route-shell';

// Rendered per request: the screen reads the current session, which is not
// available during static prerender.
export const getServerSideProps: GetServerSideProps = async () => ({ props: {} });

export default function ForgotPasswordRoute() {
  return <GuestPage><ForgotPasswordPage /></GuestPage>;
}
