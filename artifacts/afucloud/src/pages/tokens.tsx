import type { GetServerSideProps } from 'next';
import TokensPage from '@/screens/tokens';
import { ProtectedPage } from '@/components/route-shell';

// Rendered per request: the screen reads the router and the signed-in session,
// which are not available during static prerender.
export const getServerSideProps: GetServerSideProps = async () => ({ props: {} });

export default function TokensRoute() {
  return <ProtectedPage><TokensPage /></ProtectedPage>;
}
