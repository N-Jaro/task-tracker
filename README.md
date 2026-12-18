# ระบบติดตามงาน — work.nattapon.io

ระบบติดตามโครงการ งานส่วนตัว การประชุม และรายการตรวจสอบสำหรับกรอก E-Office (วิทยาลัยการคอมพิวเตอร์ มข.)
ใช้งานได้ทั้งบนคอมพิวเตอร์และมือถือ (PWA) เข้าสู่ระบบด้วยรหัสผ่านหรือลายนิ้วมือ/Face ID (Passkey) พร้อม MCP endpoint ให้ Claude และ Antigravity อ่าน-แก้ไขงานได้โดยตรง

```
work.nattapon.io/          หน้าเว็บ / PWA (ต้องล็อกอิน)
work.nattapon.io/mcp       MCP endpoint สำหรับ Claude / Antigravity (OAuth 2.1 + PKCE)
work.nattapon.io/api/...   REST API ของหน้าเว็บ (session cookie + X-Tracker CSRF guard)
```

ข้อมูลเก็บใน SQLite ไฟล์เดียวที่ `$DATA_DIR/tracker.db` และไฟล์แนบหลักฐานเก็บใน `$DATA_DIR/uploads/` (นอก `public_html` ต้องล็อกอินถึงเปิดดูได้)

---

## ความสามารถหลัก

- **ติดตามงานแบบโฟกัสความค้าง (Task Age):** แสดงระยะเวลาตั้งแต่เพิ่มงาน (เตือนสีเหลืองเมื่อค้าง ≥ 7 วัน, แดงเมื่อ ≥ 30 วัน), เพิ่มงานด่วนในบรรทัดเดียว, กด `+ อัปเดต` บันทึกความคืบหน้าพร้อมวันที่ `[YYYY-MM-DD]` โดยไม่ต้องเปิดหน้าแก้ไข
- **รองรับมือถือแบบแอป (PWA):** ติดตั้งลงหน้าจอโฮมได้ทั้ง Android และ iOS, แถบนำทางด้านล่าง, หน้าต่างดูรายละเอียดงาน/โครงการแยกจากหน้าแก้ไข, สลับธีมสว่าง/มืดได้
- **ล็อกอินด้วยลายนิ้วมือ / Face ID (Passkey):** ใช้ WebAuthn ควบคู่กับรหัสผ่านหลัก (session อยู่ได้ 30 วัน)
- **ปิดโครงการและสรุปผลงาน E-Office:** ปิดโครงการเพื่อเก็บงานย่อยเข้าคลังอัตโนมัติ พร้อมสร้างสรุปผลงานและจัดเข้าหมวดหมู่ 5 ด้านของ E-Office ในรอบประเมิน (14 พ.ย. – 13 พ.ย.) มีปุ่มเพิ่มรายการ E-Office เดี่ยวโดยไม่ต้องสร้างโครงการ
- **แนบหลักฐานได้ทั้งรูปภาพและเอกสาร:** รองรับรูปภาพ (บีบอัดอัตโนมัติก่อนอัปโหลด) และไฟล์ PDF, Word, Excel, PowerPoint, TXT, CSV, ZIP (สูงสุด 10 MB) — ไฟล์/รูปที่แนบนับเป็นหลักฐาน E-Office ทันที
- **เชื่อม Google Calendar:** อ่านตารางประชุมจาก `.ics` feed มาแสดงในหน้างาน พร้อมปุ่ม `+ สร้างงาน` และปุ่ม `เพิ่มลง Google Calendar ↗` ในหน้างาน
- **แจ้งเตือนบนมือถือ (Web Push + Telegram):** สรุปงานตอนเช้าและเตือนก่อนประชุม 15 นาที ทำงานผ่าน DirectAdmin Cron Jobs

---

## ติดตั้งบน DirectAdmin (CloudLinux Node.js Selector)

ไม่ต้องใช้ root และไม่ต้องใช้ Docker

### 1. สร้าง Subdomain + SSL ใน DirectAdmin
1. **Account Manager → Subdomain Management** → เพิ่ม `work` (ได้ `work.nattapon.io`)
2. **Account Manager → SSL Certificates** → ขอ Let's Encrypt SSL ให้ `work.nattapon.io`

### 2. โคลนโค้ดและสร้าง `.env` (ผ่าน SSH / MobaXterm)
```bash
cd ~
git clone <YOUR_REPO_URL> task-tracker
cd task-tracker
cp .env.example .env
```

### 3. สร้าง Node.js App ใน DirectAdmin
ไปที่ **Extra Features → Setup Node.js App → Create Application**:
- **Node.js version:** `22`
- **Application mode:** `Production`
- **Application root:** `task-tracker` *(อยู่นอก `public_html` เพื่อความปลอดภัย)*
- **Application URL:** `work.nattapon.io`
- **Application startup file:** `server.js`

กด **Create** แล้วกด **Run NPM Install**

### 4. ตั้งรหัสผ่าน นำเข้าโครงการเริ่มต้น และเริ่มใช้งาน
```bash
source ~/nodevenv/task-tracker/22/bin/activate
cd ~/task-tracker
npm run hash-password        # คัดลอก ADMIN_PASSWORD_HASH=... ไปใส่ใน .env
nano .env                    # ตรวจ PUBLIC_URL, TZ, DATA_DIR, ADMIN_PASSWORD_HASH
npm run seed                 # นำเข้าโครงการเริ่มต้น (ถ้าต้องการ)
mkdir -p tmp && touch tmp/restart.txt
```

ตัวอย่าง `.env`:
```env
PUBLIC_URL=https://work.nattapon.io
TZ=Asia/Bangkok
DATA_DIR=/home/nattapon/task-tracker-data
ADMIN_PASSWORD_HASH=scrypt:...
```

> **หมายเหตุเรื่อง `Authorization` header (ถ้า MCP คืน 401 ตลอด):**
> เพิ่มบรรทัดนี้ไว้ด้านบนสุดของ `~/domains/work.nattapon.io/public_html/.htaccess`:
> ```apache
> SetEnvIf Authorization "(.*)" HTTP_AUTHORIZATION=$1
> ```

---

## อัปเดตโค้ดแบบง่าย

### วิธี A: รันคำสั่งเดียวผ่าน SSH
```bash
cd ~/task-tracker && bash scripts/deploy.sh
```
สคริปต์จะ `git pull`, รัน `npm install --omit=dev` (รักษา symlink `node_modules` ของ CloudLinux) เมื่อ `package-lock.json` เปลี่ยน และ `touch tmp/restart.txt` เพื่อรีสตาร์ต Passenger โดยไม่กระทบข้อมูลใน `DATA_DIR`

### วิธี B: อัปเดตอัตโนมัติเมื่อ `git push` (GitHub Actions)
Workflow อยู่ที่ `.github/workflows/deploy.yml` แค่ตั้ง Repository Secrets ใน GitHub (**Settings → Secrets and variables → Actions**):
- `SSH_HOST`: `nattapon.io`
- `SSH_USER`: `nattapon`
- `SSH_KEY`: private SSH key (เพิ่ม public key ไว้ใน `~/.ssh/authorized_keys` บนเซิร์ฟเวอร์)
- `SSH_PORT` *(ไม่บังคับ)*: default `22`
- `APP_DIR` *(ไม่บังคับ)*: default `~/task-tracker`

---

## เชื่อมต่อ AI (MCP)

### Claude (`claude.ai`)
**Settings → Connectors → Add custom connector**
- Name: `ระบบติดตามงาน`
- URL: `https://work.nattapon.io/mcp`

### Antigravity
เพิ่มใน `~/.gemini/config/mcp_config.json`:
```json
{
  "mcpServers": {
    "task-tracker": {
      "url": "https://work.nattapon.io/mcp"
    }
  }
}
```
จากนั้นเปิด **Plugins → MCP Servers** แล้วกด Sign in เพื่ออนุญาตครั้งแรก

### เครื่องมือ MCP ทั้งหมด (14 tools)

| tool | ทำอะไร |
|---|---|
| `summary` | ภาพรวมงานค้าง เลยกำหนด ครบกำหนด 7 วัน รายการรอเข้า E-Office และความคืบหน้าโครงการ |
| `list_projects`, `create_project`, `update_project` | จัดการโครงการ (อ้างถึงด้วย id หรือชื่อบางส่วนได้) |
| `close_project` | ปิดโครงการ เก็บงานย่อยทั้งหมดเข้าคลัง และสร้างสรุปผลงานอัตโนมัติ |
| `project_eval_summary` | ดึงสรุปผลงานโครงการพร้อมรายการงานย่อยและหลักฐานทั้งหมดสำหรับกรอก E-Office |
| `list_tasks`, `get_task`, `create_task`, `update_task`, `delete_task` | จัดการงาน (`append_note` เพิ่มบันทึกพร้อมวันที่, `include_archived` ดูงานในคลัง) |
| `eoffice_catalog` | รายการ 5 ด้าน หน้า และประเภทของ E-Office ตามตัวเลือกจริง |
| `eoffice_checklist` | รายการประเมินและโครงการที่ปิดแล้วในรอบ แยกตามด้าน พร้อมสถานะและข้อมูลที่ขาด |
| `upcoming_meetings` | ดึงรายการประชุมที่กำลังจะมาถึงจาก Google Calendar (`.ics`) |

---

## ตั้งค่าเสริม (Google Calendar, Passkey, การแจ้งเตือน)

### 1. Google Calendar (`.ics` feed)
1. Google Calendar (เว็บ) → **Settings (⚙)** → เลือกปฏิทิน → **Integrate calendar** → คัดลอก **Secret address in iCal format**
2. ใส่ใน `.env`: `GCAL_ICS_URL=https://calendar.google.com/calendar/ical/.../basic.ics` *(คั่นหลายปฏิทินด้วย `,` ได้)*
3. รีสตาร์ต (`touch ~/task-tracker/tmp/restart.txt`)

### 2. ลายนิ้วมือ / Face ID (Passkey)
เปิด `https://work.nattapon.io` (ล็อกอินอยู่แล้ว) → **`⋯` → `AI / MCP`** → **`+ เพิ่มลายนิ้วมือ / Face ID เครื่องนี้`**

### 3. การแจ้งเตือนบนมือถือ (Web Push + Telegram)
1. สร้าง VAPID keys:
   ```bash
   source ~/nodevenv/task-tracker/22/bin/activate
   cd ~/task-tracker && npm run generate-vapid
   ```
   ใส่ `VAPID_PUBLIC_KEY` และ `VAPID_PRIVATE_KEY` ใน `.env`
2. *(ไม่บังคับ)* Telegram Bot: สร้างบอตกับ `@BotFather` แล้วใส่ `TELEGRAM_BOT_TOKEN` และ `TELEGRAM_CHAT_ID` ใน `.env`
3. รีสตาร์ตแอป → เปิดเว็บ/PWA บนมือถือ → **`⋯` → `AI / MCP`** → **`🔔 เปิดการแจ้งเตือนเครื่องนี้`** → **`ทดสอบส่ง`**
4. ตั้ง Cron Jobs ใน DirectAdmin (**Advanced Features → Cron Jobs**):
   - สรุปงานตอนเช้า 08:30 ทุกวัน (`30 8 * * *`):
     ```bash
     /home/nattapon/nodevenv/task-tracker/22/bin/node /home/nattapon/task-tracker/scripts/notify.js digest
     ```
   - เตือนก่อนประชุม 15 นาที ทุก 5 นาที (`*/5 * * * *`):
     ```bash
     /home/nattapon/nodevenv/task-tracker/22/bin/node /home/nattapon/task-tracker/scripts/notify.js meetings
     ```

---

## ดูแลระบบและสำรองข้อมูล

**สำรองข้อมูลอัตโนมัติ** (DirectAdmin Cron Job — สำรองทั้งฐานข้อมูล SQLite และโฟลเดอร์ไฟล์แนบ `uploads/`):
```bash
15 2 * * * sqlite3 /home/nattapon/task-tracker-data/tracker.db ".backup /home/nattapon/task-tracker-data/backup-$(date +\%a).db"
```
หรือกดปุ่ม **สำรองข้อมูล** บนหน้าเว็บเพื่อดาวน์โหลดไฟล์ JSON (หมายเหตุ: JSON สำรองเฉพาะข้อมูลข้อความ — ควรสำรองโฟลเดอร์ `/home/nattapon/task-tracker-data/uploads/` แยกต่างหากด้วย)

**กู้ข้อมูลจากไฟล์ JSON**:
```bash
source ~/nodevenv/task-tracker/22/bin/activate
cd ~/task-tracker && node scripts/import.js /path/to/backup.json
```

**ออกจากระบบทุกอุปกรณ์และยกเลิก token AI ทั้งหมด**:
```bash
source ~/nodevenv/task-tracker/22/bin/activate
cd ~/task-tracker && node -e "require('./src/db').db.exec('DELETE FROM sessions; DELETE FROM oauth_tokens')"
```

---

## ความปลอดภัย (สรุป)
- รหัสผ่านเก็บเป็น `scrypt` hash ใน `.env`; ลองผิด 5 ครั้งต่อ IP ล็อก 15 นาที; รองรับ WebAuthn Passkey
- Session cookie: `HttpOnly`, `Secure`, `SameSite=Lax`; API ที่แก้ข้อมูลต้องมี header `X-Tracker: 1` (กัน CSRF)
- MCP OAuth 2.1 + PKCE: Access token 24 ชม., rotating refresh token 180 วัน, เก็บแบบ hash ใน SQLite พร้อมล้าง unapproved DCR client อัตโนมัติ
- ไฟล์และรูปภาพแนบเก็บนอก `public_html` และต้องมี session ถึงเข้าถึงได้ผ่าน `/api/uploads/:file`
- ส่ง header `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `X-Robots-Tag: noindex, nofollow`

## ทดสอบ (สำหรับนักพัฒนา)
```bash
npm install
ADMIN_PASSWORD_HASH="$(node scripts/hash-password.js 'test-password-123' | grep ADMIN | cut -d= -f2)" \
  PUBLIC_URL=http://localhost:3000 COOKIE_SECURE=false TZ=Asia/Bangkok node server.js &
BASE=http://localhost:3000 PASSWORD=test-password-123 node scripts/test-oauth-mcp.mjs
```
