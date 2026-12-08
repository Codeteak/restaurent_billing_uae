import Image from "next/image";

type PoweredByProps = {
  className?: string;
  compact?: boolean;
};

export function PoweredBy({ className = "", compact = false }: PoweredByProps) {
  return (
    <a
      href="https://codeteak.com"
      target="_blank"
      rel="noopener noreferrer"
      className={`inline-flex items-center gap-2 rounded-md px-1.5 py-1 text-muted-foreground hover:text-foreground transition-colors ${className}`}
      aria-label="Powered by Codeteak"
    >
      {!compact && <span className="text-[10px] uppercase tracking-wider">Powered by</span>}
      <Image
        src="/codeteak-logo.png"
        alt="Codeteak"
        width={compact ? 88 : 110}
        height={compact ? 20 : 24}
        className="h-4 w-auto object-contain"
        priority={false}
      />
    </a>
  );
}

export function YaadroMark({
  variant = "icon",
  className = "",
}: {
  variant?: "icon" | "logo";
  className?: string;
}) {
  if (variant === "logo") {
    return (
      <Image
        src="/yaadro-logo.png"
        alt="Yaadro"
        width={180}
        height={48}
        className={`h-10 w-auto object-contain ${className}`}
        priority
      />
    );
  }
  return (
    <Image
      src="/yaadro-icon.png"
      alt="Yaadro"
      width={40}
      height={40}
      className={`size-9 rounded-md object-cover ${className}`}
      priority
    />
  );
}
