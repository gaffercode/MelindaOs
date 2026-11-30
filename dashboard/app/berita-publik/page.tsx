import type { Metadata } from "next";
import { DirectorShell } from "@/components/director/director-shell";
import { PublicNewsEditor } from "@/components/public-news/public-news-editor";
import { publicPrincipal } from "@/lib/access/access-control";
import { requirePagePermission } from "@/lib/director/director-access";
import { authConfiguration, protectedDirectorMode } from "@/lib/director/director-auth";
import { wibDate } from "@/lib/director/director-data";
import { listPublicNews, type StoredPublicNews } from "@/lib/public-news/public-news-store";

export const metadata: Metadata = {
  title: "Berita website | MelindaOS",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

export default async function PublicNewsPage() {
  const { principal, allowedPages } = await requirePagePermission("/berita-publik");
  let items: StoredPublicNews[] = [];
  let unavailable = "";
  if (!protectedDirectorMode()) {
    unavailable = "Berita website hanya tersedia saat dashboard memakai penyimpanan Supabase.";
  } else {
    try {
      const config = authConfiguration();
      if (!config) throw new Error("configuration");
      items = await listPublicNews(config);
    } catch {
      unavailable = "Berita website belum tersedia. Penyimpanan atau pembaruan database belum siap.";
    }
  }

  return (
    <DirectorShell
      date={wibDate()}
      pending={null}
      authenticated
      followLatest={false}
      activeSection="berita-publik"
      principal={publicPrincipal(principal)}
      allowedPages={allowedPages}
    >
      <div className="page-content director-page referral-inbox-page">
        <PublicNewsEditor initial={items} unavailable={unavailable} />
      </div>
    </DirectorShell>
  );
}
