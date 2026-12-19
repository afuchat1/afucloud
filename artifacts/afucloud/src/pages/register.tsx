import type { GetServerSideProps } from 'next';
import RegisterPage from '@/screens/register';
import { GuestPage } from '@/components/route-shell';

// Rendered per request: the screen reads the router and the current session,
// which are not available during static prerender.
export const getServerSideProps: GetServerSideProps = async () => ({ props: {} });

export default function RegisterRoute() {
  return <GuestPage><RegisterPage /></GuestPage>;
}
