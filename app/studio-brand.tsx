export function StudioBrand({ href = "/" }: { href?: string }) {
  return (
    <a className="brand studioBrand" href={href}>
      <svg viewBox="0 0 30 28" fill="currentColor" aria-hidden="true">
        <path d="M0 5h10l5 9-5 9H0l5-9zM17 5h12l-5 9 5 9H17l-5-9z" />
      </svg>
      Editori
    </a>
  );
}
