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

type FileMeta = {
  id: string;
  name: string;
  type: string;
  size: number;
  uploadedAt: string;
};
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

export function Vault() {
  const [passcode, setPasscode] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  // restore session (tab-scoped) after a refresh
  useEffect(() => {
    const saved = sessionStorage.getItem(STORAGE_KEY);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (saved) setPasscode(saved);
    setReady(true);
  }, []);

  if (!ready) return null;
  if (!passcode) {
    return (
      <Unlock
        onUnlock={(code) => {
          sessionStorage.setItem(STORAGE_KEY, code);
          setPasscode(code);
        }}
      />
    );
  }
  return (
    <Files
      passcode={passcode}
      onLock={() => {
        sessionStorage.removeItem(STORAGE_KEY);
        setPasscode(null);
      }}
    />
  );
}

function Unlock({ onUnlock }: { onUnlock: (code: string) => void }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch("/api/auth", {
        method: "POST",
        headers: { "x-passcode": code },
      });
      if (!res.ok) throw new Error(await errorOf(res));
      onUnlock(code);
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

function Files({
  passcode,
  onLock,
}: {
  passcode: string;
  onLock: () => void;
}) {
  const [files, setFiles] = useState<FileMeta[] | null>(null);
  const [uploads, setUploads] = useState<Record<string, Upload>>({});
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const headers = useCallback(() => ({ "x-passcode": passcode }), [passcode]);

  const load = useCallback(async () => {
    const res = await fetch("/api/files", { headers: headers() });
    if (res.status === 401 || res.status === 429) {
      toast.error(await errorOf(res));
      onLock();
      return;
    }
    if (!res.ok) {
      toast.error(await errorOf(res));
      return;
    }
    setFiles(((await res.json()) as { files: FileMeta[] }).files);
  }, [headers, onLock]);

  useEffect(() => {
    void load();
  }, [load]);

  function uploadOne(file: File) {
    const tmp = crypto.randomUUID();
    setUploads((u) => ({ ...u, [tmp]: { name: file.name, pct: 0 } }));
    const done = () =>
      setUploads((u) => {
        const { [tmp]: _drop, ...rest } = u;
        void _drop;
        return rest;
      });

    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/files");
    xhr.setRequestHeader("x-passcode", passcode);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) {
        const pct = Math.round((e.loaded / e.total) * 100);
        setUploads((u) => (u[tmp] ? { ...u, [tmp]: { name: file.name, pct } } : u));
      }
    };
    xhr.onload = () => {
      done();
      if (xhr.status === 201) {
        toast.success(`ฝาก "${file.name}" แล้ว`);
        void load();
      } else {
        let msg = "อัปโหลดไม่สำเร็จ";
        try {
          msg = (JSON.parse(xhr.responseText) as { error?: string }).error ?? msg;
        } catch {}
        toast.error(`${file.name}: ${msg}`);
      }
    };
    xhr.onerror = () => {
      done();
      toast.error(`${file.name}: เชื่อมต่อไม่ได้`);
    };
    const body = new FormData();
    body.append("file", file);
    xhr.send(body);
  }

  function pick(list: FileList | null) {
    if (!list) return;
    Array.from(list).forEach(uploadOne);
    if (input.current) input.current.value = "";
  }

  async function download(f: FileMeta) {
    try {
      const res = await fetch(`/api/files/${f.id}`, { headers: headers() });
      if (!res.ok) throw new Error(await errorOf(res));
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = f.name;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "ดาวน์โหลดไม่สำเร็จ");
    }
  }

  async function remove(f: FileMeta) {
    if (!confirm(`ลบ "${f.name}" ถาวร?`)) return;
    const res = await fetch(`/api/files/${f.id}`, {
      method: "DELETE",
      headers: headers(),
    });
    if (!res.ok) return toast.error(await errorOf(res));
    setFiles((cur) => cur?.filter((x) => x.id !== f.id) ?? null);
    toast.success("ลบแล้ว");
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
            <p className="text-sm text-muted-foreground">ที่ฝากไฟล์เข้ารหัส AES-256</p>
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
                    {u.pct < 100 ? `${u.pct}%` : "กำลังเข้ารหัส…"}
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
            ไฟล์ของคุณ
            {files && <Badge variant="secondary">{files.length}</Badge>}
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
                    onClick={() => download(f)}
                  >
                    <Download />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`ลบ ${f.name}`}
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
