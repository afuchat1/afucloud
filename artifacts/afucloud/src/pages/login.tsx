import type { GetServerSideProps } from 'next';
import LoginPage from '@/screens/login';
import { GuestPage } from '@/components/route-shell';

// Rendered per request: the screen reads the router and the current session,
// which are not available during static prerender.
export const getServerSideProps: GetServerSideProps = async () => ({ props: {} });

export default function LoginRoute() {
  return <GuestPage><LoginPage /></GuestPage>;
}
