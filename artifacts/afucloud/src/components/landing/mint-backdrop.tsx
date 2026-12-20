/**
 * Soft mint corner shapes that sit behind the landing hero, matching the
 * AfuCloud marketing artwork (organic green forms on a near-white page).
 */
export function MintBackdrop() {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
      <div className="absolute inset-0 bg-[#FAFDFC]" />
      <div className="absolute left-1/2 top-1/3 h-[520px] w-[900px] -translate-x-1/2 rounded-full bg-[#DFF7EC] opacity-60 blur-[120px]" />
      <svg
        className="absolute inset-0 h-full w-full"
        viewBox="0 0 1440 760"
        preserveAspectRatio="xMidYMid slice"
        fill="none"
      >
        <defs>
          <filter id="mint-soft" x="-20%" y="-20%" width="140%" height="140%">
            <feGaussianBlur stdDeviation="14" />
          </filter>
          <filter id="mint-softer" x="-20%" y="-20%" width="140%" height="140%">
            <feGaussianBlur stdDeviation="26" />
          </filter>
        </defs>

        {/* top-left mint wash behind the logo lockup */}
        <path
          d="M0 0H560C520 86 458 158 350 198C248 236 118 244 0 232Z"
          fill="#E7FAF1"
          filter="url(#mint-softer)"
        />
        <path
          d="M0 0H318C288 62 236 112 162 138C98 160 34 166 0 163Z"
          fill="#D3F3E5"
          filter="url(#mint-soft)"
        />

        {/* top-right green leaves */}
        <path
          d="M1440 0H1168C1196 66 1252 118 1330 150C1376 169 1412 176 1440 180Z"
          fill="#029B63"
        />
        <path
          d="M1440 0H1300C1322 44 1364 82 1420 106C1430 110 1436 112 1440 113Z"
          fill="#01A96C"
        />
        <path
          d="M1440 190C1360 168 1290 120 1258 44C1246 16 1242 0 1242 0H1440Z"
          fill="#BFEEDA"
          opacity="0.65"
          filter="url(#mint-soft)"
        />

        {/* bottom-left green forms */}
        <path
          d="M0 760V552C104 590 186 672 216 760Z"
          fill="#01945F"
        />
        <path
          d="M0 760V612C70 640 128 700 150 760Z"
          fill="#00A76B"
        />
        <path
          d="M0 560C150 596 268 690 312 760H0Z"
          fill="#D8F6EA"
          opacity="0.75"
          filter="url(#mint-soft)"
        />

        {/* bottom-right green forms */}
        <path
          d="M1440 760V562C1348 600 1272 682 1244 760Z"
          fill="#029B63"
        />
        <path
          d="M1440 760V628C1372 656 1316 712 1296 760Z"
          fill="#01A96C"
        />
        <path
          d="M1440 572C1300 606 1196 690 1156 760H1440Z"
          fill="#DDF8EC"
          opacity="0.7"
          filter="url(#mint-soft)"
        />
      </svg>
    </div>
  );
}
