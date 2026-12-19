import type { GetServerSideProps } from 'next';
import ConfirmEmailPage from '@/screens/confirm-email';

// The confirmation screen reads the token from the URL fragment on the client,
// so it is rendered per request instead of being prerendered at build time.
export const getServerSideProps: GetServerSideProps = async () => ({ props: {} });

export default ConfirmEmailPage;
