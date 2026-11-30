🎨 StickerHub

<div align="center">

Create. Customize. Organize. Share.

Your creative space for WhatsApp stickers.

منصتك الإبداعية لإنشاء ملصقات واتساب وتعديلها وتنظيمها ومشاركتها.

![GitHub Repository](https://img.shields.io/badge/GitHub-StickerHub-181717?style=for-the-badge&logo=github) ![TypeScript](https://img.shields.io/badge/TypeScript-Ready-3178C6?style=for-the-badge&logo=typescript) ![React](https://img.shields.io/badge/React-19-61DAFB?style=for-the-badge&logo=react) ![Supabase](https://img.shields.io/badge/Supabase-Backend-3FCF8E?style=for-the-badge&logo=supabase) ![Cloudflare](https://img.shields.io/badge/Cloudflare-Workers-F38020?style=for-the-badge&logo=cloudflare)

English • العربية • Features • Installation

</div>

<a id="-english"></a>

🇬🇧 English
📖 About StickerHub

StickerHub is a modern, bilingual-friendly platform designed to make creating, customizing, organizing, and sharing WhatsApp sticker packs simple and enjoyable.

Whether you want to turn your favorite photos into stickers, design custom packs, explore community creations, or export your work for WhatsApp, StickerHub brings everything together in one place.

With a browser-based sticker editor, background removal, pack management, and a responsive interface, StickerHub makes sticker creation accessible to everyone.

✨ Features
🎨 AI Sticker Maker
Upload up to 30 images at once.
Remove image backgrounds using AI or local browser processing.
Keep original images as a fallback.
Customize stickers with borders, shadows, text, and emojis.
Support for Arabic and English text.
Ready-made design templates:
White Border
Black Border
Neon Glow
Cartoon
Meme
Minimal
Undo and redo functionality.
Zoom and before/after comparison.
📦 Sticker Pack Management
Create and customize sticker packs.
Add pack names, descriptions, categories, and covers.
Organize sticker order.
Save packs as drafts or publish them.
Preview stickers before publishing.
🔍 Explore & Discover
Browse published sticker packs.
Search and filter sticker collections.
Sort by newest and most popular.
Filter static, animated, and audio-associated content.
📤 Upload & Media Support
Drag-and-drop uploads.
Upload multiple stickers at once.
File-type validation.
Animated sticker previews.
Audio file support (MP3, OGG, WebM).
Browser-based audio recording.
💬 WhatsApp Export
Export stickers as 512 × 512 WebP images.
Transparent backgrounds.
Generate sticker tray icons.
Generate manifest.json.
Download complete sticker packs as ZIP archives.
Note: ZIP files are not directly importable into WhatsApp. Use a compatible sticker-import application to import the exported stickers.
👤 User Profiles & Favorites
Personal user profiles.
Published sticker collections.
Favorite sticker packs.
Download statistics.
🛡️ Admin Dashboard
Platform statistics.
User management.
Sticker pack moderation.
Review submissions before publishing.
Manage categories and reports.
Monitor storage and usage.
🌙 Modern User Interface
Dark mode by default.
Glassmorphism-inspired design.
Arabic RTL and English LTR support.
Responsive layouts.
Mobile and desktop compatibility.
🛠️ Tech Stack
Technology	Purpose
React 19	User interface
TypeScript	Type-safe development
Tailwind CSS 4	Styling
Vite / Client build tooling	Frontend build
Supabase	Database, authentication and storage
PostgreSQL	Relational database
Supabase Auth	User authentication
Row Level Security	Database access control
Cloudflare Workers	API and server-side execution
Supabase Edge Functions	Serverless functions
Drizzle ORM	Database operations
TanStack Query	Data fetching and caching
Framer Motion	UI animations
Lucide Icons	Interface icons
Canvas API	Image editing and processing
Web Workers	Background image processing
🚀 Installation
Prerequisites

Make sure you have the following installed:

Bun (version 1.3.10 or compatible)
Git
A Supabase account
A Cloudflare account if deploying the Worker
1. Clone the repository
bash
git clone https://github.com/vantom-404/StickerHub.git

cd StickerHub

2. Install dependencies
bash
bun install

3. Configure environment variables

Create your local environment file:

bash
cp .env.example .env


Configure the required Supabase values:

env
VITE_SUPABASE_URL=your_supabase_project_url

VITE_SUPABASE_PUBLISHABLE_KEY=your_supabase_publishable_key

VITE_API_BASE=

SUPABASE_URL=your_supabase_project_url

SUPABASE_PUBLISHABLE_KEY=your_supabase_publishable_key


Replace the placeholders with your actual Supabase project credentials.

Security:

Never commit your .env file.
Never expose your Supabase Service Role Key in frontend code.
Configure server-side secrets using Cloudflare Wrangler.

For administrative functionality, configure:

bash
wrangler secret put SUPABASE_SERVICE_ROLE_KEY

4. Configure Supabase
Create a Supabase project.
Open the deploy/ directory.
Follow the provided database schema and setup instructions.
Configure authentication and storage.
Verify your environment variables.
5. Build the project

Run the available project scripts:

bash
bun run build


To check TypeScript:

bash
bun run typecheck

6. Deployment

StickerHub supports a serverless deployment architecture using Supabase and Cloudflare.

Refer to the deploy/ directory for the relevant configuration and deployment instructions.

📱 WhatsApp Sticker Import

To use your exported stickers in WhatsApp:

Open StickerHub.
Create a new sticker pack.
Add and customize your stickers.
Export your pack as a ZIP file.
Open a compatible sticker-import application on Android or iOS.
Import the exported sticker files.
Add the sticker pack to WhatsApp.

Important: Audio associated with stickers is stored separately on StickerHub. It is not a native WhatsApp audio-sticker feature.

📁 Project Structure
text
StickerHub/
│
├── client/          # Frontend application
│
├── server/          # Backend and API logic
│
├── deploy/          # Deployment and database setup
│
├── drizzle/         # Database configuration
│
├── .env.example     # Environment variables template
│
├── package.json     # Dependencies and scripts
│
├── bun.lock         # Bun lockfile
│
└── README.md        # Project documentation

🤝 Contributing

Contributions are welcome!

If you have an idea, feature request, or bug fix:

Fork this repository.
Create a new branch.
Make your changes.
Test your implementation.
Submit a Pull Request.
bash
git checkout -b feature/your-feature-name

git commit -m "Add: your feature description"

git push origin feature/your-feature-name

🐛 Bug Reports & Feature Requests

Found a bug or have an idea?

Please open an issue:

GitHub Issues

📄 License

Please refer to the repository's license terms before redistributing or using StickerHub in other projects.

<a id="-العربية"></a>

🇪🇬 العربية
📖 نبذة عن StickerHub

StickerHub هي منصة حديثة لإنشاء ملصقات واتساب وتخصيصها وتنظيمها ومشاركتها بسهولة.

سواء كنت تريد تحويل صورك الشخصية إلى ملصقات، أو تصميم حزم ملصقات خاصة بك، أو استكشاف إبداعات المستخدمين الآخرين، فإن StickerHub توفر لك الأدوات اللازمة في مكان واحد.

تجمع المنصة بين محرر ملصقات يعمل مباشرة من المتصفح، وأدوات إزالة الخلفية، وإدارة حزم الملصقات، وواجهة استخدام عصرية تدعم العربية والإنجليزية.

✨ المميزات
🎨 صانع الملصقات بالذكاء الاصطناعي
رفع حتى 30 صورة في المرة الواحدة.
إزالة خلفيات الصور باستخدام الذكاء الاصطناعي أو المعالجة المحلية داخل المتصفح.
الاحتفاظ بالصورة الأصلية عند الحاجة.
إضافة الحدود والظلال والنصوص والرموز التعبيرية.
دعم الكتابة باللغتين العربية والإنجليزية.
قوالب تصميم جاهزة:
إطار أبيض.
إطار أسود.
توهج نيون.
كرتوني.
ميمز.
تصميم بسيط.
التراجع وإعادة التعديلات.
تكبير الصور ومقارنة النتائج قبل وبعد التعديل.
📦 إدارة حزم الملصقات
إنشاء حزم ملصقات مخصصة.
إضافة الاسم والوصف والتصنيف وصورة الغلاف.
ترتيب الملصقات داخل الحزمة.
حفظ الحزم كمسودات أو نشرها.
معاينة الملصقات قبل النشر.
🔍 استكشاف الملصقات
تصفح حزم الملصقات المنشورة.
البحث والتصفية.
ترتيب النتائج حسب الأحدث والأكثر شعبية.
تصنيف الملصقات الثابتة والمتحركة والمرتبطة بالصوت.
📤 رفع الملفات والوسائط
رفع الملفات بالسحب والإفلات.
رفع عدة ملصقات دفعة واحدة.
التحقق من أنواع الملفات.
معاينة الملصقات المتحركة.
دعم ملفات الصوت MP3 وOGG وWebM.
تسجيل الصوت مباشرة من المتصفح.
💬 تصدير ملصقات واتساب
تصدير الملصقات بصيغة WebP.
أبعاد 512 × 512 بكسل.
خلفية شفافة.
إنشاء أيقونة الحزمة.
إنشاء ملف manifest.json.
تحميل الحزمة كاملة بصيغة ZIP.
ملاحظة: ملف ZIP لا يمكن استيراده مباشرة إلى واتساب؛ يجب استخدام تطبيق خارجي متوافق لاستيراد الملصقات.
👤 الملفات الشخصية والمفضلة
ملفات شخصية للمستخدمين.
عرض الحزم المنشورة.
إضافة الحزم إلى المفضلة.
إحصائيات التحميل.
🛡️ لوحة تحكم الإدارة
إحصائيات المنصة.
إدارة المستخدمين.
مراجعة حزم الملصقات قبل نشرها.
إدارة التصنيفات والبلاغات.
مراقبة التخزين والاستخدام.
🌙 واجهة استخدام عصرية
الوضع الداكن افتراضيًا.
تصميم Glassmorphism.
دعم اتجاه RTL للعربية وLTR للإنجليزية.
تصميم متجاوب مع الهواتف وأجهزة الكمبيوتر.
واجهة بسيطة وسهلة الاستخدام.
🛠️ التقنيات المستخدمة
التقنية	الاستخدام
React 19	بناء واجهة المستخدم
TypeScript	كتابة كود منظم وآمن الأنواع
Tailwind CSS 4	تنسيق الواجهات
Supabase	قاعدة البيانات والمصادقة والتخزين
PostgreSQL	قاعدة البيانات
Cloudflare Workers	تشغيل واجهات API
Supabase Edge Functions	الوظائف الخلفية
Drizzle ORM	التعامل مع قاعدة البيانات
TanStack Query	جلب البيانات وإدارتها
Framer Motion	الرسوم المتحركة
Lucide Icons	الأيقونات
Canvas API	تعديل ومعالجة الصور
Web Workers	معالجة الصور في الخلفية
🚀 طريقة التثبيت والتشغيل
المتطلبات

تأكد من تثبيت:

Bun
Git
حساب Supabase
حساب Cloudflare عند نشر Worker.
1. تحميل المشروع
bash
git clone https://github.com/vantom-404/StickerHub.git

cd StickerHub

2. تثبيت المكتبات
bash
bun install

3. إعداد متغيرات البيئة

انسخ ملف الإعدادات:

bash
cp .env.example .env


ثم أضف بيانات مشروع Supabase:

env
VITE_SUPABASE_URL=your_supabase_project_url

VITE_SUPABASE_PUBLISHABLE_KEY=your_supabase_publishable_key

VITE_API_BASE=

SUPABASE_URL=your_supabase_project_url

SUPABASE_PUBLISHABLE_KEY=your_supabase_publishable_key


استبدل القيم التجريبية ببيانات مشروعك الحقيقية.

تنبيه أمني:

لا ترفع ملف .env إلى GitHub.
لا تضع مفتاح Service Role داخل كود الواجهة الأمامية.
استخدم Cloudflare Wrangler لإضافة الأسرار الخاصة بالخادم.
4. إعداد قاعدة البيانات
أنشئ مشروعًا على Supabase.
افتح مجلد deploy/.
نفّذ تعليمات إعداد قاعدة البيانات الموجودة بداخله.
أعد إعداد المصادقة والتخزين.
تأكد من صحة متغيرات البيئة.
5. بناء المشروع
bash
bun run build


لفحص TypeScript:

bash
bun run typecheck

6. النشر

يمكن نشر المشروع باستخدام البنية المعتمدة على Supabase وCloudflare.

راجع مجلد deploy/ للحصول على ملفات الإعداد وتعليمات النشر.

📱 طريقة إضافة الملصقات إلى واتساب
افتح StickerHub.
أنشئ حزمة ملصقات جديدة.
أضف الصور وعدّلها كما تريد.
صدّر الحزمة بصيغة ZIP.
افتح تطبيقًا متوافقًا مع استيراد ملصقات واتساب.
استورد ملفات الملصقات.
أضف الحزمة إلى واتساب.

ملاحظة: الملفات الصوتية المرتبطة بالملصقات تُخزّن بشكل منفصل، وليست ميزة ملصقات صوتية أصلية في واتساب.

🤝 المساهمة في تطوير المشروع

نرحب بجميع المساهمات والأفكار التي تساعد على تحسين StickerHub!

للمشاركة:

قم بعمل Fork للمستودع.
أنشئ فرعًا جديدًا.
نفّذ التعديلات المطلوبة.
اختبر التغييرات.
أرسل Pull Request.
🐛 الإبلاغ عن المشاكل والاقتراحات

إذا واجهت مشكلة أو لديك اقتراح لتطوير المنصة، يمكنك فتح Issue على GitHub:

الإبلاغ عن مشكلة أو اقتراح ميزة جديدة

📄 الترخيص

يرجى مراجعة شروط الترخيص الموجودة في المستودع قبل إعادة توزيع المشروع أو استخدامه في مشاريع أخرى.

<div align="center">

⭐ Support StickerHub

If you like this project, consider giving it a star on GitHub!

إذا أعجبك المشروع، لا تنسَ دعمه بإضافة نجمة ⭐ على GitHub.

⭐ Star this repository

Made with ❤️ for sticker lovers.

صُنع بكل ❤️ لعشاق الملصقات.

Back to Top

</div>
