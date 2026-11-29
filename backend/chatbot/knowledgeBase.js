// backend/chatbot/knowledgeBase.js
// Verified single-source-of-truth HOGO (CampusRide) Knowledge Base covering all 30 app areas.
// Every fact is grounded strictly in implemented backend & mobile source files.

const KNOWLEDGE_SECTIONS = [
  {
    id: 'registration-login',
    topic: 'Registration and Login',
    keywords: ['register', 'signup', 'sign up', 'create account', 'login', 'sign in', 'password', 'otp', 'forgot password', 'device', 'single device'],
    content: `Registration & Login in HOGO:
• Account creation requires Full Name, 10-digit Phone, College Email, College USN, College/University, Gender, Password (min 6 chars), a mandatory live Selfie, and a College ID Card photo. Roles: Seeker (find rides), Provider (offer rides), or Both.
• Providers can also add vehicle details (and Driving License in KYC) during or after signup.
• Single-device login security: One active session per device is allowed; signing in on a new device prompts to sign out the other device.
• Forgot Password uses email OTP verification: Send OTP (60s resend cooldown) -> Verify OTP -> Reset Password.`
  },
  {
    id: 'college-verification',
    topic: 'College Verification',
    keywords: ['college', 'university', 'campus', 'other college', 'custom college', 'campus domain', 'college list'],
    content: `College Verification & Directory:
• Select your college from the searchable college directory during registration.
• If your college is not listed, choose "Other", enter your custom college name in the second input box, and submit. Admin receives a NEW_COLLEGE_REQUEST notification to review and standardize it.
• Rides and Campus Community rooms are scoped to your verified college so only students from the same institution match together.`
  },
  {
    id: 'user-profiles',
    topic: 'User Profiles',
    keywords: ['profile', 'edit profile', 'phone number', '90 days', 'cooldown', 'emergency contact', 'usn', 'photo', 'selfie'],
    content: `User Profiles (Menu > My Profile):
• Displays your Name, Email, College, USN, Role, KYC status, registered vehicles, and profile photo.
• You can edit Gender, Emergency Contact (10-digit number), USN, and Profile Photo anytime.
• Phone Number cooldown: You can update your phone number only once every 90 days for campus safety.
• Name, email, and approved vehicle numbers cannot be edited directly by users—contact Campus Support if correction is required.`
  },
  {
    id: 'student-identity-verification',
    topic: 'Student Identity Verification',
    keywords: ['student id', 'identity', 'usn', 'college id card', 'privacy', 'real name', 'badge'],
    content: `Student Identity Verification:
• Every non-admin account verifies campus affiliation via College ID Card, live Selfie, and USN.
• To protect student privacy, ride cards and booking requests display your verified USN instead of broadcasting your full personal name publicly.`
  },
  {
    id: 'kyc-verification',
    topic: 'KYC Verification',
    keywords: ['kyc', 'verification', 'documents', 'driving license', 'aadhaar', 'selfie', 'approve', 'rejected', 'pending'],
    content: `KYC Verification (Menu > KYC Verification):
• Providers (and "Both" role users wanting to offer rides) must have KYC status "approved" before creating rides.
• Required documents: College ID Card photo and front-camera Selfie (mandatory), plus Driving License and Vehicle details for ride providers. Files must be JPEG, PNG, or WebP under 5MB and are stored privately.
• Statuses: not submitted, pending, approved, or rejected. Campus Admins review pending submissions and approve, reject (with remarks), or revoke KYC.`
  },
  {
    id: 'vehicle-registration',
    topic: 'Vehicle Registration and Verification',
    keywords: ['vehicle', 'car', 'bike', 'suv', 'xuv', 'plate', 'registration number', 'rc', 'change vehicle', 'add vehicle', 'edit vehicle'],
    content: `Vehicle Registration & Policy (My Profile > Vehicle Details):
• Tap "+ Add Vehicle" or "+ Add Another" to submit Vehicle Registration Number (validated Indian standard or BH plate format), Vehicle Model/Name, and Type (Bike, Car, SUV, XUV).
• Global plate uniqueness: One vehicle registration number cannot be registered across two separate student accounts (returns conflict error).
• Submitted vehicles enter "pending" admin review (typically reviewed within 24 hours).
• Approved vehicle details are locked for safety and cannot be edited directly; if you change your vehicle, contact Campus Support from the menu with your new RC.`
  },
  {
    id: 'creating-rides',
    topic: 'Creating Rides',
    keywords: ['create ride', 'post ride', 'offer ride', 'need a ride', 'publish', 'seats', 'active ride limit'],
    content: `Offering / Creating a Ride (Dashboard > "Need a Ride" / OfferRide):
• Requires role "provider" or "both" and KYC status "approved".
• Enter Pickup & Drop locations (search, tap map, drag pin, GPS, or Start/Drop at campus chips), choose Ride Now or Schedule (later date/time), pick verified Vehicle and available Seats (1 to 6), and tap Post Ride.
• Active Ride Limit: Providers may hold only 1 active immediate ("Ride Now" / in-progress) ride at a time, and cannot post while holding an active pending/accepted booking as a seeker. Future scheduled rides can still be added. Stale active rides older than 3 hours are auto-cancelled.`
  },
  {
    id: 'searching-rides',
    topic: 'Searching for Rides',
    keywords: ['search ride', 'find a ride', 'browse rides', 'no match', 'route alerts', 'radius'],
    content: `Searching for Rides (Dashboard > "Find a Ride"):
• Both Pickup location and Drop location are mandatory and must be distinct points.
• Searches active college-scoped rides matching your route corridor, selected vehicle filter, and optional Women-Only filter.
• If no exact rides match, you can post a request in Campus Community or set a Route Alert for future matches.`
  },
  {
    id: 'ride-matching',
    topic: 'Ride Matching',
    keywords: ['match', 'matching', 'algorithm', 'route corridor', 'campus match', 'college scoped'],
    content: `How HOGO Ride Matching Works:
• Matching pairs students from the same verified campus heading along nearby pickup and drop points, honoring available seats and Women-Only ride preferences.`
  },
  {
    id: 'booking-rides',
    topic: 'Booking Rides',
    keywords: ['book', 'booking', 'request seat', 'seats', 'pickup code', 'pending request', 'my bookings'],
    content: `Booking a Ride:
• From search results or Ride Details, tap Book Ride to request available seats.
• The booking starts as "pending" until the provider accepts or rejects it in Ride Requests.
• Track your requests in Menu > My Bookings.`
  },
  {
    id: 'booking-acceptance',
    topic: 'Booking Acceptance and Rejection',
    keywords: ['accept', 'reject', 'ride requests', 'provider bookings', 'confirmed', 'phone revealed'],
    content: `Booking Acceptance & Rejection (Menu > Ride Requests):
• Providers inspect pending seeker requests showing seeker USN, requested seats, college, and calculated per-seat fare before accepting or rejecting.
• Phone numbers stay hidden while pending, are revealed for coordination once accepted, and are hidden again once the ride is completed for privacy.
• On completed rides, confirmed ("accepted") buddies are displayed at the top of the Ride Requests summary.`
  },
  {
    id: 'ride-cancellation',
    topic: 'Ride Cancellation',
    keywords: ['cancel', 'cancellation', 'refund', 'cancel reason', 'withdraw booking'],
    content: `Ride & Booking Cancellation:
• Seekers can cancel a booking before ride departure from My Bookings or Live Tracking and must choose a cancellation reason (Change in Plans, Found Another Ride, Rider Delay, Pickup/Destination Changed, Safety Concerns, Emergency/Personal Reason, Other Reason).
• Providers can cancel an active ride from Ride Requests or Live Tracking, which notifies all affected seekers.
• There are zero cancellation fees or penalties in the app.`
  },
  {
    id: 'recurring-rides',
    topic: 'Recurring Rides',
    keywords: ['recurring', 'repeat', 'daily ride', 'every day', 'weekday', 'weekly', 'schedule', 'scheduled'],
    content: `Scheduled & Recurring Rides Status:
• Providers can switch between "Ride Now" and "Schedule" (later date and time) in the "Need a Ride" screen, allowing future scheduled rides alongside an active ride.
• Automated daily or weekly recurring ride generation is NOT currently available in the mobile app—please post each upcoming scheduled ride separately.`
  },
  {
    id: 'women-only-rides',
    topic: 'Women-Only Rides',
    keywords: ['women', 'women only', 'female', 'ladies', 'girls only', 'safety filter'],
    content: `Women-Only Rides:
• Only female providers can enable the "Women Only" toggle when creating a ride.
• In Find a Ride, only female students can toggle or view Women-Only rides for added comfort and campus safety.`
  },
  {
    id: 'cost-sharing-payments',
    topic: 'Cost-Sharing and Payments',
    keywords: ['cost', 'fare', 'price', 'payment', 'pay', 'upi', 'cash', 'wallet', 'razorpay', 'split', 'subscription', 'plan', 'fee'],
    content: `Cost-Sharing & Payments:
• Estimated per-seat ride fares are automatically shown in the app before you post or book a ride (providers can also set a custom per-seat amount). Internal fare calculation formulas and business/subscription details are not shared.
• Payment options: In-app wallets and online UPI checkout are NOT built inside HOGO—all fares are settled directly between rider and passenger via UPI or Cash upon arrival.`
  },
  {
    id: 'pickup-drop-locations',
    topic: 'Pickup and Drop Locations',
    keywords: ['pickup', 'drop', 'location', 'pin', 'drag pin', 'stop plan', 'multi pickup', 'address', 'search location', 'gps'],
    content: `Pickup & Drop Locations (Map Picker & Search):
• Pick locations via address search, Campus shortcut buttons, GPS recenter, tapping anywhere on the map, or dragging the amber pin directly on the map.
• Providers with multiple accepted passengers can open Stop Plan to view the ordered pickup and drop stop sequence.`
  },
  {
    id: 'map-functionality',
    topic: 'Map Functionality',
    keywords: ['map', 'openstreetmap', 'route', 'directions', 'polyline', 'eta'],
    content: `In-App Maps & Routes:
• HOGO shows interactive campus and city street maps for picking locations and viewing rides.
• If route directions are temporarily unavailable, you can still choose locations using address search or pinning on the map.`
  },
  {
    id: 'live-tracking',
    topic: 'Live GPS Tracking',
    keywords: ['tracking', 'live tracking', 'track', 'driver location', 'reached', 'arrived', 'stale', 'follow driver'],
    content: `Live GPS Tracking:
• Once a ride is accepted or started, open the Active Ride card on Dashboard (or Bookings) to launch Live Tracking with Follow Driver / Recenter controls.
• Flow: Arrived at Pickup -> Safety Checklist -> Start Ride -> Drop/Complete Ride.`
  },
  {
    id: 'ride-chat',
    topic: 'Ride Chat',
    keywords: ['ride chat', 'message driver', 'message passenger', 'in-ride chat', 'talk to buddy'],
    content: `Real-Time Ride Chat:
• Inside an active booking's Live Tracking screen, accepted passengers and the provider can exchange real-time messages.
• Access to ride chat is restricted strictly to the ride provider, confirmed passengers, and campus safety admins.`
  },
  {
    id: 'college-community',
    topic: 'College Community',
    keywords: ['community', 'posts', 'campus chat', 'lounge', 'anonymous', 'pdf', 'like', 'reply', 'comment'],
    content: `College Community & Campus Chat (Community Screen):
• Scoped to your registered college. Includes Community Posts and real-time Campus Chat.
• You can publish text posts, attach images (with interactive Rotate & Crop editor) or PDFs in chat, like/reply to posts, delete your own posts/messages, or post anonymously (your student identity remains protected in public output; admins retain moderation oversight).`
  },
  {
    id: 'notifications',
    topic: 'Notifications',
    keywords: ['notification', 'notifications', 'push', 'alerts', 'bell', 'badge', 'clear notification', 'swipe'],
    content: `Notifications (Bell Icon > Notifications):
• Receives real-time in-app alerts and push notifications for booking requests, acceptances, rejections, arrival, cancellations, walk joins, KYC updates, and admin notices.
• Swipe left (or tap ✕) to clear items or tap "Mark all read".
• Account suspension or revocation notifications stay displayed cleanly in Notifications without redirecting you to other screens.`
  },
  {
    id: 'walk-together',
    topic: 'Walk Together (Nadi)',
    keywords: ['walk', 'nadi', 'walk together', 'walking', 'pedestrian', 'campus walk'],
    content: `Walk Together / Nadi (Dashboard > Nadi):
• Designed for students walking across or near campus who want a walking companion.
• Post your origin, destination, and time slot as a walk post in your campus community, or tap Join on an active peer walk post to coordinate and receive join notifications.`
  },
  {
    id: 'safety-checklist',
    topic: 'Pre-Ride Safety Checklist',
    keywords: ['checklist', 'safety checklist', 'pre-ride', 'start ride', 'verify driver'],
    content: `Pre-Ride Safety Checklist:
• Before starting the ride at pickup, driver arrives and marks arrival.
• Both rider and passenger complete the pre-ride safety checklist verifying the driver's USN, vehicle model/plate, and safe route before the ride starts.`
  },
  {
    id: 'sos-functionality',
    topic: 'SOS Emergency Functionality',
    keywords: ['sos', 'emergency', 'panic', '112', 'helpline', 'sms', 'call', 'emergency contact'],
    content: `SOS Emergency System (Live Tracking Screen):
• Available to active ride participants via the red SOS button on Live Tracking.
• Alerts your configured emergency contact and campus admins, and offers one-tap native SMS/call options including India Emergency Helpline 112 (chat alone does NOT automatically contact police).`
  },
  {
    id: 'incident-reporting',
    topic: 'Incident Reporting',
    keywords: ['incident', 'report', 'complaint', 'harassment', 'unsafe driving', 'fare dispute', 'road incident'],
    content: `Incident Reporting (Menu > Report Incident):
• Supports two categories:
  1. Ride Incidents: Physical Threat/Violence/Harassment, Verbal Abuse/Rude Behavior, Fare Dispute/Non-Payment, Booking/Pickup/Cancellation Issue, Vehicle Damage/Spills/Prohibited Items, Fake Booking/Privacy Violation, Other.
  2. Rider/Road Incidents: Near-Miss/Dangerous situation, Accident/Collision, Vehicle Breakdown/Problem, Tyre/Fuel Problem, Unsafe/Rash Driving, Road Hazard/External Damage, Medical Emergency, Security/Theft/Robbery, Traffic/Law Enforcement Issue, Other Incident.
• Server assigns severity (Low, Medium, High, Critical) and notifies admins for investigation, warnings (3 warnings -> automatic suspension), or account blocks.`
  },
  {
    id: 'ratings-reviews',
    topic: 'Ratings and Reviews',
    keywords: ['rating', 'ratings', 'review', 'stars', 'feedback', 'score'],
    content: `Ratings & Reviews (Ratings Screen):
• After completing a ride, participants can submit a 1 to 5 star rating and optional comment for their co-commuter.
• Each ride can only be rated once per participant. Aggregated ratings appear on user profiles.`
  },
  {
    id: 'account-settings',
    topic: 'Account Settings and Theme',
    keywords: ['settings', 'theme', 'dark mode', 'light mode', 'sign out', 'logout', 'menu', 'support'],
    content: `Account Settings, Appearance & Menu:
• Toggle Dark / Light Mode directly on the Dashboard hero card or Profile screen.
• Access Profile, My Bookings, Ride Requests, KYC Verification, Report Incident, Contact Support, and Rewards from the Dashboard/TopHeader Menu.
• Sign Out immediately clears your device session and disconnects active sessions cleanly.`
  },
  {
    id: 'account-deletion',
    topic: 'Account Deletion',
    keywords: ['delete account', 'remove account', 'close account', 'deactivate'],
    content: `Account Deletion Status:
• Self-service in-app account deletion is NOT currently available as an automated button inside Profile.
• To request permanent deletion of your account and associated rides/bookings, please submit a request via Menu > Contact Support (which emails campus support administrators) so an Admin can process deletion.`
  },
  {
    id: 'privacy-data-protection',
    topic: 'Privacy and Data Protection',
    keywords: ['privacy', 'data protection', 'security', 'kyc privacy', 'suspension', 'blocked', 'revoked'],
    content: `Privacy & Data Protection in HOGO:
• Unrelated users only see minimal public profile fields; personal email, phone, and USN are hidden from non-participants, and phone numbers are hidden again after ride completion.
• KYC documents are stored privately and restricted to the account owner and verified campus admins.
• Suspended or blocked accounts are restricted with zero access to rides, chats, or community features.`
  },
  {
    id: 'technical-troubleshooting',
    topic: 'Technical Troubleshooting',
    keywords: ['error', 'bug', 'timeout', 'slow', 'stuck', 'loading', 'cannot login', 'logged out', 'gps not working', 'location permission', 'suspended'],
    content: `Technical Troubleshooting:
• App feels slow on first open: Wait a few seconds and retry if the server is waking up; your session stays signed in automatically.
• Logged into another device error: Tap "Log out other device & sign in here" on Login to continue on your current device.
• Map or GPS not centering: Grant Foreground Location permission in device settings and tap the GPS recenter button.
• Selfies or documents failing to upload: Ensure Camera/Gallery permission is granted and the photo is under 5MB in JPEG, PNG, or WebP format.
• Account suspended/blocked: Shows a lock screen with the reason; tap "Check Status" if sanctions were lifted, or contact Campus Support.`
  },
];

module.exports = { KNOWLEDGE_SECTIONS };
