import type { GetServerSideProps } from 'next';
import StoragePage from '@/screens/storage';
import { ProtectedPage } from '@/components/route-shell';

// Rendered per request: the screen reads the router and the signed-in session,
// which are not available during static prerender.
export const getServerSideProps: GetServerSideProps = async () => ({ props: {} });

export default function StorageRoute() {
  return <ProtectedPage><StoragePage /></ProtectedPage>;
}
