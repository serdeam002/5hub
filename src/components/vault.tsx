"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Download,
  File as FileIcon,
  KeyRound,
  Loader2,
  LockKeyhole,
  LogOut,
  ShieldCheck,
  Trash2,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { deriveMasterKey, fromB64 } from "@/lib/fcrypto";
import {
  downloadFile,
  listFiles,
  uploadFile,
  type FileMeta,
  type Session,
} from "@/lib/transfer";

type Upload = { name: string; pct: number };

const STORAGE_KEY = "5hub-passcode";

function formatSize(n: number) {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`;
}

async function errorOf(res: Response) {
  try {
    return ((await res.json()) as { error?: string }).error ?? "เกิดข้อผิดพลาด";
  } catch {
    return "เกิดข้อผิดพลาด";
  }
}

async function openSession(passcode: string): Promise<Session> {
  const res = await fetch("/api/auth", { method: "POST", headers: { "x-passcode": passcode } });
  if (!res.ok) throw new Error(await errorOf(res));
  const { salt } = (await res.json()) as { salt: string };
  return { passcode, master: await deriveMasterKey(passcode, fromB64(salt)) };
}

export function Vault() {
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);

  // restore session (tab-scoped) after a refresh
  useEffect(() => {
    const saved = sessionStorage.getItem(STORAGE_KEY);
    (saved ? openSession(saved).catch(() => null) : Promise.resolve(null)).then((s) => {
      if (s) setSession(s);
      else sessionStorage.removeItem(STORAGE_KEY);
      setReady(true);
    });
  }, []);

  if (!ready) return null;
  if (!session) {
    return (
      <Unlock
        onUnlock={(s) => {
          sessionStorage.setItem(STORAGE_KEY, s.passcode);
          setSession(s);
        }}
      />
    );
  }
  return (
    <Files
      session={session}
      onLock={() => {
        sessionStorage.removeItem(STORAGE_KEY);
        setSession(null);
      }}
    />
  );
}

function Unlock({ onUnlock }: { onUnlock: (s: Session) => void }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      onUnlock(await openSession(code));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "เกิดข้อผิดพลาด");
      setCode("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="w-full max-w-sm">
      <CardHeader>
        <div className="mb-2 flex size-10 items-center justify-center rounded-lg bg-primary text-primary-foreground">
          <LockKeyhole className="size-5" />
        </div>
        <CardTitle className="font-heading text-xl">5hub</CardTitle>
        <CardDescription>
          ใส่รหัสเพื่อฝากและเข้าถึงไฟล์ของคุณ ไฟล์ทุกไฟล์ถูกเข้ารหัสก่อนจัดเก็บ
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="passcode">รหัสผ่าน</Label>
            <div className="relative">
              <KeyRound className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                id="passcode"
                type="password"
                inputMode="numeric"
                autoComplete="off"
                autoFocus
                value={code}
                onChange={(e) => setCode(e.target.value)}
                className="pl-9"
                placeholder="••••"
              />
            </div>
          </div>
          <Button type="submit" className="w-full" disabled={busy || !code}>
            {busy && <Loader2 className="animate-spin" />}
            ปลดล็อก
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

function Files({ session, onLock }: { session: Session; onLock: () => void }) {
  const [files, setFiles] = useState<FileMeta[] | null>(null);
  const [uploads, setUploads] = useState<Record<string, Upload>>({});
  const [downloads, setDownloads] = useState<Record<string, number>>({});
  const [dragging, setDragging] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const { files, unreadable } = await listFiles(session);
      setFiles(files);
      if (unreadable > 0) {
        toast.error(`มี ${unreadable} ไฟล์ที่ถอดรหัสไม่ได้ (อาจเป็นไฟล์เวอร์ชันเก่า)`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "โหลดรายการไม่สำเร็จ");
      if (err instanceof Error && /รหัสผ่าน|เกินไป/.test(err.message)) onLock();
    }
  }, [session, onLock]);

  useEffect(() => {
    // initial data load; setState happens after awaited network calls
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  async function uploadOne(file: File) {
    const tmp = crypto.randomUUID();
    setUploads((u) => ({ ...u, [tmp]: { name: file.name, pct: 0 } }));
    try {
      await uploadFile(file, session, (f) =>
        setUploads((u) => (u[tmp] ? { ...u, [tmp]: { name: file.name, pct: Math.round(f * 100) } } : u)),
      );
      toast.success(`ฝาก "${file.name}" แล้ว`);
      void load();
    } catch (err) {
      toast.error(`${file.name}: ${err instanceof Error ? err.message : "อัปโหลดไม่สำเร็จ"}`);
    } finally {
      setUploads(({ [tmp]: _drop, ...rest }) => {
        void _drop;
        return rest;
      });
    }
  }

  function pick(list: FileList | null) {
    if (!list) return;
    Array.from(list).forEach((f) => void uploadOne(f));
    if (input.current) input.current.value = "";
  }

  async function download(f: FileMeta) {
    if (f.id in downloads) return;
    setDownloads((d) => ({ ...d, [f.id]: 0 }));
    try {
      const blob = await downloadFile(f, session, (p) =>
        setDownloads((d) => ({ ...d, [f.id]: Math.round(p * 100) })),
      );
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = f.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "ดาวน์โหลดไม่สำเร็จ");
    } finally {
      setDownloads(({ [f.id]: _drop, ...rest }) => {
        void _drop;
        return rest;
      });
    }
  }

  async function deleteRequest(f: FileMeta) {
    const res = await fetch(`/api/files/${f.id}`, {
      method: "DELETE",
      headers: { "x-passcode": session.passcode },
    });
    if (!res.ok) throw new Error(await errorOf(res));
  }

  function forget(ids: string[]) {
    const gone = new Set(ids);
    setFiles((cur) => cur?.filter((x) => !gone.has(x.id)) ?? null);
    setSelected((cur) => new Set([...cur].filter((id) => !gone.has(id))));
  }

  async function remove(f: FileMeta) {
    if (!confirm(`ลบ "${f.name}" ถาวร?`)) return;
    try {
      await deleteRequest(f);
      forget([f.id]);
      toast.success("ลบแล้ว");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "ลบไม่สำเร็จ");
    }
  }

  const chosen = (files ?? []).filter((f) => selected.has(f.id));
  const allSelected = !!files?.length && chosen.length === files.length;

  function toggle(id: string, on: boolean) {
    setSelected((cur) => {
      const next = new Set(cur);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  async function downloadSelected() {
    setBulkBusy(true);
    try {
      // one at a time: keeps memory low and avoids browsers blocking a burst of downloads
      for (const f of chosen) await download(f);
    } finally {
      setBulkBusy(false);
    }
  }

  async function removeSelected() {
    const list = chosen;
    if (list.length === 0) return;
    const preview = list.slice(0, 5).map((f) => `• ${f.name}`).join("\n");
    const more = list.length > 5 ? `\n… และอีก ${list.length - 5} ไฟล์` : "";
    if (!confirm(`ลบ ${list.length} ไฟล์ถาวร? ย้อนกลับไม่ได้\n\n${preview}${more}`)) return;
    setBulkBusy(true);
    try {
      const results = await Promise.allSettled(list.map(deleteRequest));
      forget(list.filter((_, i) => results[i].status === "fulfilled").map((f) => f.id));
      const failed = results.filter((r) => r.status === "rejected").length;
      if (failed) toast.error(`ลบไม่สำเร็จ ${failed} จาก ${list.length} ไฟล์`);
      else toast.success(`ลบ ${list.length} ไฟล์แล้ว`);
    } finally {
      setBulkBusy(false);
    }
  }

  const pending = Object.entries(uploads);

  return (
    <div className="w-full max-w-2xl space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="flex size-10 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <ShieldCheck className="size-5" />
          </div>
          <div>
            <h1 className="font-heading text-xl font-semibold leading-tight">5hub</h1>
            <p className="text-sm text-muted-foreground">เข้ารหัสในเบราว์เซอร์ด้วย AES-256 ก่อนส่ง</p>
          </div>
        </div>
        <Button variant="outline" size="sm" onClick={onLock}>
          <LogOut /> ล็อก
        </Button>
      </div>

      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          pick(e.dataTransfer.files);
        }}
        className={`flex flex-col items-center gap-3 rounded-xl border-2 border-dashed p-8 text-center transition-colors ${
          dragging ? "border-primary bg-primary/5" : "border-border"
        }`}
      >
        <Upload className="size-6 text-muted-foreground" />
        <div>
          <p className="font-medium">ลากไฟล์มาวางที่นี่</p>
          <p className="text-sm text-muted-foreground">รองรับทุกนามสกุล ทีละหลายไฟล์ได้</p>
        </div>
        <Button onClick={() => input.current?.click()}>เลือกไฟล์</Button>
        <input
          ref={input}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => pick(e.target.files)}
        />
      </div>

      {pending.length > 0 && (
        <Card size="sm">
          <CardContent className="space-y-3">
            {pending.map(([id, u]) => (
              <div key={id} className="space-y-1.5">
                <div className="flex justify-between gap-2 text-sm">
                  <span className="truncate">{u.name}</span>
                  <span className="text-muted-foreground">
                    {u.pct}%
                  </span>
                </div>
                <Progress value={u.pct} />
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            {!!files?.length && (
              <Checkbox
                aria-label="เลือกทั้งหมด"
                checked={allSelected}
                indeterminate={chosen.length > 0 && !allSelected}
                disabled={bulkBusy}
                onCheckedChange={(on) =>
                  setSelected(on ? new Set(files.map((f) => f.id)) : new Set())
                }
              />
            )}
            ไฟล์ของคุณ
            {files && <Badge variant="secondary">{files.length}</Badge>}
            {chosen.length > 0 && (
              <div className="ml-auto flex items-center gap-2">
                <span className="text-sm font-normal text-muted-foreground">
                  เลือก {chosen.length}
                </span>
                <Button size="sm" variant="outline" disabled={bulkBusy} onClick={downloadSelected}>
                  <Download /> ดาวน์โหลด
                </Button>
                <Button size="sm" variant="destructive" disabled={bulkBusy} onClick={removeSelected}>
                  <Trash2 /> ลบ
                </Button>
              </div>
            )}
          </CardTitle>
        </CardHeader>
        <CardContent>
          {files === null ? (
            <div className="flex justify-center py-8 text-muted-foreground">
              <Loader2 className="animate-spin" />
            </div>
          ) : files.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              ยังไม่มีไฟล์ — ลองฝากไฟล์แรกได้เลย
            </p>
          ) : (
            <ul className="divide-y">
              {files.map((f) => (
                <li key={f.id} className="flex items-center gap-3 py-3">
                  <Checkbox
                    aria-label={`เลือก ${f.name}`}
                    checked={selected.has(f.id)}
                    disabled={bulkBusy}
                    onCheckedChange={(on) => toggle(f.id, on)}
                  />
                  <FileIcon className="size-5 shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{f.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {formatSize(f.size)} ·{" "}
                      {new Date(f.uploadedAt).toLocaleString("th-TH")}
                    </p>
                  </div>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`ดาวน์โหลด ${f.name}`}
                    disabled={f.id in downloads}
                    onClick={() => download(f)}
                  >
                    {f.id in downloads ? (
                      <span className="text-xs tabular-nums">{downloads[f.id]}%</span>
                    ) : (
                      <Download />
                    )}
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`ลบ ${f.name}`}
                    disabled={bulkBusy}
                    onClick={() => remove(f)}
                  >
                    <Trash2 />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
