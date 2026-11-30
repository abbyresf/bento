const PRIVACY_SECTIONS = [
  {
    id: 'overview',
    heading: 'Overview',
    body: 'Bento ("we," "us," or "our") is an independent meal planning application for university students. This Privacy Policy explains what personal information we collect, how we use it, who we share it with, and what rights you have over your data. By creating an account or using Bento, you agree to the practices described here.',
  },
  {
    id: 'what-we-collect',
    heading: 'Information We Collect',
    body: 'You give us your email address and password when you register. If you sign in with Google or Apple, we receive your email and an account ID from them instead, and Apple can hide your email behind a relay address. You also give us your age, sex, height, weight, activity level and goal, which we use to work out calorie and macro targets. You give us your dietary restrictions, food allergies and the ingredients you avoid. As you use Bento, we store the meals you confirm, the dishes you rate, your favorites, your streak, the quests you claim and the piece Bento wears. We store your answers to surveys, the suggestions you post and the feedback you send. If you turn on reminders, we store a notification token for your device. If you use Buddies, we store the display name you choose, your links to other students, the invites you create and the I\'m here taps you send. We also receive technical data when you use Bento, including your IP address and device type, which our infrastructure providers handle. We do not collect your legal name, phone number, contacts, photos, GPS location or payment information.',
  },
  {
    id: 'health-data',
    heading: 'Dietary and Health-Related Data',
    body: 'Your restrictions, allergies, body measurements and nutrition goals are sensitive. We use them only to build your plate and your reminders. We do not sell them and we do not share them with advertisers. We never disclose them to your university, dining staff, your buddies or anyone else in a form that identifies you.',
  },
  {
    id: 'how-we-use',
    heading: 'How We Use Your Information',
    body: 'We use your information to run Bento. That means building your plate from your goals, restrictions and the dining hall menu, keeping your streak and quests, and sending the reminders you turn on. We also record how Bento is used: when you open the app, which screens you view, how long it stays open, and actions such as confirming a meal or rating a dish. This shows us what works and what to fix. These records carry your account ID, not your name or email, and never include what you ate, your restrictions, your measurements or anything you type. We combine information from many students into counts, such as how many students have a gluten restriction, and share those counts with university dining teams and research partners who work with BentoPulse. Those reports never contain individual records, names or emails. We may use your email to send service messages such as account verification or policy updates. We do not send marketing email without your consent.',
  },
  {
    id: 'buddies',
    heading: 'Buddies',
    body: 'Buddies lets you connect with other students at your university. You pick a display name of up to 20 characters. Your buddies see that name and never your email. One of you sends an invite code or link and the other accepts it. Buddies see only what you choose to share. When you tap I\'m here, you pick the dining hall, the meal, how long it lasts (30, 60 or 90 minutes) and which buddies to tell. They see that hall, that meal and the time you tapped until it ends or you tap I\'ve left. Bento does not use GPS or your phone\'s location. We delete each tap a day after it ends. A shared streak counts the days you both confirmed a meal. Your buddies never see what you ate, your restrictions, allergies, measurements, goals or ratings. You can stop sharing with one buddy, remove a buddy or block someone at any time. When you pick a Mystery plate dish for a buddy, Bento checks today\'s dishes against their dietary settings on our servers and tells you only which dishes fit. You never see their settings, and they never see yours. Your buddy sees the dish you picked at the top of Today. We store the dish you pick for a buddy, the color you pick together, and your I did it tap on a Rainbow plate, until either of you deletes an account. Bento does not know what you ate for a Rainbow or Bento plate and trusts your tap. For Cover for me, Bento sends your buddy one short reminder line with your display name, and we keep a record of that nudge. For Twin day and Outfit swap, an agreed day shows each buddy the outfit the other is wearing, which buddies can already see, until midnight. For Pick of the week, your buddy sees the dish you name and nothing else from your ratings. Removing or blocking ends the shared streak. University dining teams and research partners never see who your buddies are. If you delete your account, your buddy links, invites and taps are deleted and your buddies simply stop seeing you.',
  },
  {
    id: 'sharing',
    heading: 'Information Sharing',
    body: 'We do not sell your personal information. We share it only with the services that run Bento. Supabase stores your data and handles sign in. Vercel hosts the website and the servers that send reminders. Apple delivers notifications to iPhones and handles Sign in with Apple, and Google handles Sign in with Google. PostHog stores the usage records described above. If you use the contact form on our website, EmailJS delivers your message to us. These providers handle data for us under their own privacy terms. University dining teams and research partners receive aggregated reports only, never individual records. We may disclose information if the law requires it or to protect people\'s safety. Nothing else is shared. We do not track you across other companies\' apps or websites.',
  },
  {
    id: 'university',
    heading: 'University and Dining Hall Data',
    body: 'Bento is not affiliated with, endorsed by, or sponsored by any university or its dining services. Dining hall menu data used within the app is sourced from publicly available information. We are not responsible for the accuracy or completeness of that data. If you believe dining data is incorrect, please verify directly with your dining hall.',
  },
  {
    id: 'retention',
    heading: 'Data Retention',
    body: 'We keep your account data while your account is active. You can delete your account in Settings and it takes effect at once. Deleting removes your profile, restrictions, meal history, ratings, favorites, streak, quests, buddy links, invites, I\'m here taps, survey answers and notification settings. Some things stay. Suggestions are anonymous and not tied to your account, so we cannot find and remove yours. Feedback messages and requests to add a university stay with the link to your account removed. Email bentodining@gmail.com and we will delete one of these within 30 days. Counts that combine many students cannot be traced to you and may remain. Usage records are kept for up to one year. Email bentodining@gmail.com and we will delete yours within 30 days.',
  },
  {
    id: 'your-rights',
    heading: 'Your Rights',
    body: 'You have the right to access the personal information we hold about you, request corrections to inaccurate data, delete your account and personal data, and withdraw consent to any processing based on consent. Account deletion is available directly in Settings. To exercise any other right, contact us at bentodining@gmail.com. If you are located in the European Economic Area, you also have the right to lodge a complaint with your local data protection authority.',
  },
  {
    id: 'security',
    heading: 'Security',
    body: 'We take reasonable technical and organizational measures to protect your data. All data is encrypted in transit via TLS and at rest via Supabase\'s infrastructure. Passwords are hashed and never stored in plain text. No method of transmission or storage is 100% secure, and we cannot guarantee absolute security. We encourage you to use a strong, unique password for your account.',
  },
  {
    id: 'cookies',
    heading: 'Cookies and Local Storage',
    body: 'Bento uses browser storage and sign-in tokens to keep you signed in and save your preferences. In the iOS app the same information is kept in the app\'s own storage, and the home-screen widget keeps a copy of today\'s plate on your device. The buddy list widget also keeps a read-only access code that can only list which buddies are at a dining hall, and pictures of your buddies\' Bento. Signing out removes them. Bento also keeps a random analytics ID there so usage records from one device stay together, and signing out replaces it. We do not use third-party tracking cookies or advertising cookies. Clearing your browser storage or deleting the app signs you out.',
  },
  {
    id: 'notifications',
    heading: 'Notifications',
    body: 'If you turn on reminders, we store a token for your device or browser so we can send them. Apple or your browser\'s push service delivers each notification. We use it only for the notifications you chose, such as meal and streak reminders and, if you turn on buddy alerts, a note that a buddy tapped I\'m here. That note shows the buddy\'s name and the dining hall. You can turn them off in Settings or in your phone\'s settings, and signing out stops reminders on that device.',
  },
  {
    id: 'children',
    heading: "Children's Privacy",
    body: 'Bento is not directed to children under the age of 13 and we do not knowingly collect personal information from anyone under 13. If you believe a child under 13 has provided us with personal information, please contact us at bentodining@gmail.com and we will delete it promptly.',
  },
  {
    id: 'changes',
    heading: 'Changes to This Policy',
    body: 'We may update this Privacy Policy from time to time. When we do, we will update the "Last updated" date at the top of this page. For material changes, we will notify you via the app or by email. Continued use of Bento after changes are posted constitutes your acceptance of the revised policy.',
  },
  {
    id: 'contact',
    heading: 'Contact Us',
    body: 'If you have questions, concerns, or requests regarding this Privacy Policy or your personal data, please contact us at bentodining@gmail.com. We will respond within 30 days.',
  },
];

export default PRIVACY_SECTIONS;
