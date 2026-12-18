# ระบบติดตามงาน — work.nattapon.io

ระบบติดตามโครงการและงานส่วนตัว พร้อมรายการตรวจสอบสำหรับกรอก E-Office (วิทยาลัยการคอมพิวเตอร์ มข.)
เข้าใช้ได้คนเดียวด้วยรหัสผ่าน และมี MCP endpoint ให้ Claude อ่านและแก้ไขงานได้โดยตรงจากทุกบทสนทนา

```
work.nattapon.io/          หน้าเว็บ (ต้องล็อกอิน)
work.nattapon.io/mcp       MCP endpoint สำหรับ Claude (OAuth — ต้องใส่รหัสผ่านเพื่ออนุญาตครั้งแรก)
work.nattapon.io/api/...   API ของหน้าเว็บ (ใช้ session cookie)
```

ข้อมูลเก็บใน SQLite ไฟล์เดียว: `$DATA_DIR/tracker.db` (แนะนำให้เก็บนอกโฟลเดอร์โค้ด เช่น `/home/nattapon/task-tracker-data`)

---

## ติดตั้งบน DirectAdmin (CloudLinux Node.js Selector)

ไม่ต้องใช้ root และไม่ต้องใช้ Docker

### 1. สร้าง Subdomain + SSL ใน DirectAdmin
1. **Account Manager → Subdomain Management** → เพิ่ม `work` (ได้ `work.nattapon.io`)
2. **Account Manager → SSL Certificates** → ขอ Let's Encrypt SSL ให้ `work.nattapon.io`

### 2. โคลนโค้ดและตั้งค่า `.env` (ผ่าน SSH / MobaXterm)
```bash
cd ~
git clone <YOUR_GITHUB_REPO_URL> task-tracker
cd task-tracker
cp .env.example .env

# สร้างรหัสผ่าน hash (อย่างน้อย 10 ตัวอักษร)
/opt/alt/alt-nodejs22/root/usr/bin/node scripts/hash-password.js
# คัดลอกบรรทัด ADMIN_PASSWORD_HASH=... ไปวางใน .env
nano .env
```
ตรวจค่าใน `.env`:
```env
PUBLIC_URL=https://work.nattapon.io
TZ=Asia/Bangkok
DATA_DIR=/home/nattapon/task-tracker-data
ADMIN_PASSWORD_HASH=scrypt:...
```

### 3. สร้าง Node.js App ใน DirectAdmin
ไปที่ **Extra Features → Setup Node.js App → Create Application**:
- **Node.js version:** `22`
- **Application mode:** `Production`
- **Application root:** `task-tracker`
- **Application URL:** `work.nattapon.io`
- **Application startup file:** `server.js`

กด **Create** แล้วกด **Run NPM Install**

### 4. นำเข้าโครงการเริ่มต้น (16 โครงการ)
รันใน MobaXterm (หรือกด **Run JS Script → seed** ใน Setup Node.js App):
```bash
source ~/nodevenv/task-tracker/22/bin/activate
cd ~/task-tracker
npm run seed
```
แล้วกด **Restart** ใน Setup Node.js App (หรือ `mkdir -p tmp && touch tmp/restart.txt`)

เปิด `https://work.nattapon.io` → ล็อกอิน → ควรเห็น 16 โครงการ

> **หมายเหตุเรื่อง `Authorization` header (ถ้า Claude เชื่อม `/mcp` แล้วติด 401 ตลอด):**
> เพิ่มบรรทัดนี้ไว้ด้านบนสุดของ `~/domains/work.nattapon.io/public_html/.htaccess`:
> ```apache
> SetEnvIf Authorization "(.*)" HTTP_AUTHORIZATION=$1
> ```

### 5. เชื่อมกับ Claude
ใน claude.ai: **Settings → Connectors → Add custom connector**
- Name: `ระบบติดตามงาน`
- URL: `https://work.nattapon.io/mcp`

กด Connect → หน้า "อนุญาตการเข้าถึง" ของระบบจะเปิดขึ้น → ใส่รหัสผ่าน → เสร็จ
หลังจากนั้นพูดกับ Claude ได้ทุกบทสนทนา เช่น
- "เพิ่มงาน ตรวจข้อสอบกลางภาค Data Structure ส่ง 25 ธ.ค."
- "งานบรรยาย ทสจ. เสร็จแล้ว ใช้ประเมิน E-Office หลักฐานคือหนังสือเชิญ"
- "สัปดาห์นี้มีอะไรค้างบ้าง" / "รอบ 2570 ด้านวิจัยยังขาดอะไร"

ดู/ยกเลิกแอปที่เชื่อมต่อได้ที่ปุ่ม **การเชื่อมต่อ AI** บนหน้าเว็บ

---

## อัปเดตโค้ดแบบง่าย

### วิธี A: รันคำสั่งเดียวผ่าน SSH (MobaXterm)
```bash
cd ~/task-tracker && bash scripts/deploy.sh
```
สคริปต์จะ `git pull`, รัน `npm ci --omit=dev` เฉพาะตอนที่ `package-lock.json` เปลี่ยน, แล้ว `touch tmp/restart.txt` ให้ Passenger รีสตาร์ตเองโดยไม่กระทบข้อมูลใน `DATA_DIR`

### วิธี B: อัปเดตอัตโนมัติเมื่อ `git push` (GitHub Actions)
มี workflow พร้อมแล้วที่ `.github/workflows/deploy.yml` แค่เพิ่ม Repository Secrets ใน GitHub (**Settings → Secrets and variables → Actions**):
- `SSH_HOST`: `nattapon.io`
- `SSH_USER`: `nattapon`
- `SSH_KEY`: private SSH key ที่เพิ่ม public key ไว้ใน `~/.ssh/authorized_keys` บนเซิร์ฟเวอร์
- `SSH_PORT` *(ไม่บังคับ)*: default `22`
- `APP_DIR` *(ไม่บังคับ)*: default `~/task-tracker`

---

## เครื่องมือ MCP ที่ Claude ใช้ได้

| tool | ทำอะไร |
|---|---|
| `summary` | ภาพรวม: งานค้าง เลยกำหนด ครบกำหนด 7 วัน ความคืบหน้าโครงการ |
| `list_projects`, `create_project`, `update_project` | จัดการโครงการ (อ้างถึงด้วย id หรือชื่อบางส่วนได้) |
| `list_tasks`, `get_task`, `create_task`, `update_task`, `delete_task` | จัดการงาน (`append_note` เพิ่มบันทึกพร้อมวันที่) |
| `eoffice_catalog` | หน้าและประเภทของ E-Office ตามตัวเลือกจริง |
| `eoffice_checklist` | รายการประเมินของรอบ แยกตามด้าน พร้อมสถานะและข้อมูลที่ขาด |
| `upcoming_meetings` | ดึงรายการประชุมจาก Google Calendar (`.ics`) ที่กำลังจะมาถึง |

### เชื่อม Google Calendar (ไม่บังคับ)
1. เปิด Google Calendar บนเว็บ → **Settings (⚙) → Settings** → เลือกปฏิทินทางซ้าย
2. เลื่อนลงไปที่ **Integrate calendar** → คัดลอก **Secret address in iCal format** (`https://calendar.google.com/calendar/ical/.../basic.ics`)
3. เพิ่มลงใน `.env` บนเซิร์ฟเวอร์ (ใส่หลายปฏิทินคั่นด้วย `,` ได้):
   ```env
   GCAL_ICS_URL=https://calendar.google.com/calendar/ical/.../basic.ics
   ```
4. รีสตาร์ตแอป (`touch ~/task-tracker/tmp/restart.txt`) — รายการประชุมจะขึ้นในหน้า **งาน** พร้อมปุ่ม **+ สร้างงาน** และในหน้าแก้ไขงานมีปุ่ม **เพิ่มลง Google Calendar ↗**

### ตั้งค่าการแจ้งเตือนบนมือถือ (Web Push + Telegram)
1. **สร้าง VAPID keys (สำหรับ Web Push):**
   ```bash
   source ~/nodevenv/task-tracker/22/bin/activate
   cd ~/task-tracker && npm run generate-vapid
   ```
   คัดลอก `VAPID_PUBLIC_KEY` และ `VAPID_PRIVATE_KEY` ไปใส่ใน `.env`
2. **Telegram Bot (ไม่บังคับ):** สร้างบอตกับ `@BotFather` แล้วใส่ `TELEGRAM_BOT_TOKEN` และ `TELEGRAM_CHAT_ID` ใน `.env`
3. รีสตาร์ตแอป (`touch ~/task-tracker/tmp/restart.txt`) → เปิดเว็บในมือถือ → **`⋯` → `AI / MCP`** → กด **`🔔 เปิดการแจ้งเตือนเครื่องนี้`** → กด **`ทดสอบส่ง`**
4. **ตั้ง Cron Jobs ใน DirectAdmin** (**Advanced Features → Cron Jobs**):
   - สรุปงานตอนเช้า 08:30 ทุกวัน (`30 8 * * *`):
     ```bash
     /home/nattapon/nodevenv/task-tracker/22/bin/node /home/nattapon/task-tracker/scripts/notify.js digest
     ```
   - เตือนก่อนประชุม 15 นาที ทุก 5 นาที (`*/5 * * * *`):
     ```bash
     /home/nattapon/nodevenv/task-tracker/22/bin/node /home/nattapon/task-tracker/scripts/notify.js meetings
     ```

ระบบตรวจข้อมูลทุกครั้ง: ประเภท E-Office ต้องตรงกับตัวเลือกจริง วันที่ต้องเป็น YYYY-MM-DD สัดส่วน 0–1
ไม่มีเครื่องมือลบโครงการ (ลบได้จากหน้าเว็บเท่านั้น)

---

## ดูแลระบบ

**สำรองข้อมูล** — ปุ่ม "สำรองข้อมูล" บนหน้าเว็บ (ไฟล์ JSON) หรือตั้ง Cron Job ใน DirectAdmin (**Advanced Features → Cron Jobs**):
```bash
15 2 * * * sqlite3 /home/nattapon/task-tracker-data/tracker.db ".backup /home/nattapon/task-tracker-data/backup-$(date +\%a).db"
```

**กู้จากไฟล์ JSON**:
```bash
source ~/nodevenv/task-tracker/22/bin/activate
cd ~/task-tracker && node scripts/import.js /path/to/backup.json
```

**เปลี่ยนรหัสผ่าน**: รัน `npm run hash-password` แก้ `.env` แล้ว `touch ~/task-tracker/tmp/restart.txt`
ถ้าต้องการให้ทุกอุปกรณ์และ Claude ออกจากระบบทันที:
```bash
source ~/nodevenv/task-tracker/22/bin/activate
cd ~/task-tracker && node -e "require('./src/db').db.exec('DELETE FROM sessions; DELETE FROM oauth_tokens')"
```

---

## ความปลอดภัย (สรุป)
- รหัสผ่านเก็บเป็น scrypt hash ใน `.env`; ลองผิด 5 ครั้งต่อ IP ล็อก 15 นาที
- Session cookie: HttpOnly, Secure, SameSite=Lax; API ที่แก้ข้อมูลต้องมี header `X-Tracker` (กัน CSRF)
- Token ของ Claude: ใช้ได้ 24 ชม. ต่ออายุด้วย refresh token (หมุนเวียน, 180 วัน) เก็บเป็น hash; OAuth pending state เก็บใน SQLite รองรับการรีสตาร์ตของ Passenger
- การลงทะเบียน client (DCR) เปิดไว้ตามมาตรฐาน MCP พร้อมระบบล้าง client ที่ไม่ได้ใช้งานอัตโนมัติ
- หน้าเว็บส่ง `noindex` และ `X-Frame-Options: DENY`

## ทดสอบ (สำหรับนักพัฒนา)
```bash
npm install
ADMIN_PASSWORD_HASH="$(node scripts/hash-password.js 'test-password-123' | grep ADMIN | cut -d= -f2)" \
  PUBLIC_URL=http://localhost:3000 COOKIE_SECURE=false TZ=Asia/Bangkok node server.js &
BASE=http://localhost:3000 PASSWORD=test-password-123 node scripts/test-oauth-mcp.mjs
```
ทดสอบขั้นตอน OAuth ทั้งหมดแบบเดียวกับ claude.ai และเรียกเครื่องมือ MCP ทุกตัว (22 ข้อ) — ใช้กับฐานข้อมูลทดสอบเท่านั้น เพราะสคริปต์จะสร้างงานทดสอบ
