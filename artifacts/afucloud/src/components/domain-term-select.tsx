import { CART_TERM_OPTIONS } from '@/lib/domain-cart';

type DomainTermSelectProps = {
  years: number;
  onChange: (years: number) => void;
  disabled?: boolean;
};

/**
 * How many years the domains are bought for. A whole term is paid up front, so
 * the cart total follows the choice.
 */
export function DomainTermSelect({ years, onChange, disabled }: DomainTermSelectProps) {
  return (
    <div className="flex items-center justify-between gap-3" data-testid="select-cart-years">
      <span className="text-sm text-muted-foreground">Registration term</span>
      <div className="flex flex-wrap justify-end gap-1.5">
        {CART_TERM_OPTIONS.map(option => (
          <button
            key={option}
            type="button"
            onClick={() => onChange(option)}
            disabled={disabled}
            aria-pressed={years === option}
            data-testid={`button-cart-years-${option}`}
            className={`inline-flex h-8 items-center rounded-full border px-2.5 text-xs font-semibold transition-colors disabled:opacity-50 ${
              years === option
                ? 'border-primary bg-primary/10 text-primary'
                : 'border-border text-muted-foreground hover:bg-accent hover:text-foreground'
            }`}
          >
            {option} yr{option === 1 ? '' : 's'}
          </button>
        ))}
      </div>
    </div>
  );
}
