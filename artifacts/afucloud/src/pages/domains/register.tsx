import type { GetServerSideProps } from 'next';
import { useRouter } from 'next/router';
import { PageHeader } from '@/components/page-header';
import { ProtectedPage } from '@/components/route-shell';
import { DomainCartReturn } from '@/screens/domain-cart-return';
import { DomainRegistrationPanel } from '@/screens/domain-registration-panel';

// Rendered per request: the page reads the query string from the router, which
// is not available during static prerender.
export const getServerSideProps: GetServerSideProps = async () => ({ props: {} });

export default function DomainRegistrationRoute() {
  const router = useRouter();
  const domainName = router.isReady && typeof router.query.domainName === 'string'
    ? router.query.domainName
    : undefined;
  // A cart checkout returns here with the cart's first order id, so every
  // domain paid for together is finished on one screen.
  const cartId = router.isReady && typeof router.query.cart === 'string'
    ? router.query.cart
    : undefined;

  return (
    <ProtectedPage>
      <div className="space-y-6">
        <PageHeader
          title={cartId ? 'Finish your domain cart' : 'Register a domain'}
          description={cartId
            ? 'Payment confirmed each domain in your cart. AfuCloud is registering them with the details you confirmed.'
            : 'Confirm current availability, review pricing, and complete the legal registrant details.'}
          docsSection="domains"
        />
        {cartId
          ? <DomainCartReturn groupId={cartId} />
          : <DomainRegistrationPanel registrationPage initialDomainName={domainName} />}
      </div>
    </ProtectedPage>
  );
}
