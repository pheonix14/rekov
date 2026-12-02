import type { Language } from '@/data/i18n';

export type SymptomKey =
  | 'chest_pain'
  | 'fever_cold'
  | 'stomach'
  | 'bone_joint'
  | 'head_dizzy'
  | 'skin_rash'
  | 'eye_ent'
  | 'child_sick'
  | 'women_care'
  | 'sugar_bp'
  | 'dental'
  | 'emergency_cut';

export interface MobileFormCopy {
  title: string;
  subtitle: string;
  langLabel: string;
  validBadge: string;
  checking: string;
  expiredTitle: string;
  expiredDesc: string;
  stepBasic: string;
  stepIssue: string;
  stepExtra: string;
  fullNameLabel: string;
  fullNamePlaceholder: string;
  phoneLabel: string;
  phonePlaceholder: string;
  ageLabel: string;
  agePlaceholder: string;
  dobToggle: string;
  dobLabel: string;
  genderLabel: string;
  genderMale: string;
  genderFemale: string;
  genderOther: string;
  areaLabel: string;
  areaPlaceholder: string;
  bloodGroupLabel: string;
  bloodUnknown: string;
  emergencyToggleTitle: string;
  emergencyToggleDesc: string;
  symptomSectionTitle: string;
  symptomSectionHint: string;
  speakBtn: string;
  listeningBtn: string;
  complaintLabel: string;
  complaintPlaceholder: string;
  classifierCardTitle: string;
  classifierAnalyzing: string;
  classifierHint: string;
  classifierDeptLabel: string;
  classifierDoctorLabel: string;
  classifierUrgencyHigh: string;
  classifierUrgencyStd: string;
  deptLabel: string;
  deptAutoOption: string;
  deptAutoBadge: string;
  submitBtn: string;
  submittingBtn: string;
  footerHint: string;
  validationError: string;
  submitError: string;
  ageBrackets: {
    child: string;
    youth: string;
    adult: string;
    middle: string;
    senior: string;
  };
  symptoms: Record<SymptomKey, { title: string; sub: string }>;
  upload: {
    title: string;
    subtitle: string;
    docTypeLabel: string;
    chooseFile: string;
    chooseHint: string;
    uploading: string;
    uploadedCount: string;
    syncing: string;
    remove: string;
    doneTitle: string;
    doneDesc: string;
    skipBtn: string;
    doneBtnPrefix: string;
    privacyNote: string;
    missingSession: string;
    docTypes: {
      prescription: string;
      insurance: string;
      id_proof: string;
      lab_report: string;
      xray: string;
      other: string;
    };
  };
}

export const SPEECH_LOCALES: Record<Language, string> = {
  EN: 'en-IN',
  HI: 'hi-IN',
  BN: 'bn-IN',
  SAT: 'hi-IN',
  KVN: 'hi-IN',
  HOC: 'hi-IN',
  UNW: 'hi-IN',
  TA: 'ta-IN',
  TE: 'te-IN',
  MR: 'mr-IN',
  GU: 'gu-IN',
  UR: 'ur-IN',
  KN: 'kn-IN',
  ML: 'ml-IN',
  PA: 'pa-IN',
};

const EN_COPY: MobileFormCopy = {
  title: 'EASY PATIENT CHECK-IN',
  subtitle: 'MediVERSE Hospital — Tap pictures or speak in your language',
  langLabel: 'CHOOSE YOUR LANGUAGE',
  validBadge: '5 MIN QR ACTIVE',
  checking: 'Verifying QR session...',
  expiredTitle: 'QR SESSION EXPIRED',
  expiredDesc: 'This 5-minute QR code has expired. Please scan the new QR code shown on the kiosk screen.',
  stepBasic: '1. WHO IS VISITING?',
  stepIssue: '2. WHAT PROBLEM DO YOU HAVE?',
  stepExtra: '3. EXTRA HELP & DEPARTMENT',
  fullNameLabel: 'PATIENT FULL NAME *',
  fullNamePlaceholder: 'Type full name (e.g. Ramesh Kumar)',
  phoneLabel: '10-DIGIT MOBILE NUMBER *',
  phonePlaceholder: '10-digit phone number',
  ageLabel: 'AGE (TAP A BOX OR TYPE)',
  agePlaceholder: 'Years',
  dobToggle: 'Have exact Date of Birth? Tap here',
  dobLabel: 'DATE OF BIRTH (OPTIONAL)',
  genderLabel: 'GENDER',
  genderMale: 'Male',
  genderFemale: 'Female',
  genderOther: 'Other',
  areaLabel: 'VILLAGE / AREA / CITY (OPTIONAL)',
  areaPlaceholder: 'Enter village, ward or street name',
  bloodGroupLabel: 'BLOOD GROUP (IF KNOWN)',
  bloodUnknown: 'Not Sure',
  emergencyToggleTitle: 'URGENT / SERIOUS CONDITION',
  emergencyToggleDesc: 'Turn ON if patient has severe pain, heavy bleeding, fainting, or trouble breathing',
  symptomSectionTitle: 'TAP WHAT HURTS OR FEELS WRONG',
  symptomSectionHint: 'Tap 1 or more picture cards. Our smart classifier will choose the right doctor automatically.',
  speakBtn: 'SPEAK PROBLEM',
  listeningBtn: 'LISTENING... TAP TO STOP',
  complaintLabel: 'OR WRITE / SPEAK IN YOUR WORDS',
  complaintPlaceholder: 'Say what is wrong (for example: fever since 2 days, chest tightness, knee pain)...',
  classifierCardTitle: 'SMART ISSUE CLASSIFIER',
  classifierAnalyzing: 'Analyzing your symptoms...',
  classifierHint: 'Tap any card above or describe your problem to automatically route to the right clinic.',
  classifierDeptLabel: 'Recommended Clinic',
  classifierDoctorLabel: 'Duty Doctor',
  classifierUrgencyHigh: 'URGENT PRIORITY',
  classifierUrgencyStd: 'STANDARD OPD',
  deptLabel: 'HOSPITAL DEPARTMENT',
  deptAutoOption: 'Auto-select from classifier',
  deptAutoBadge: 'AUTO CLASSIFIED',
  submitBtn: 'SUBMIT & CONTINUE',
  submittingBtn: 'Submitting...',
  footerHint: 'Next step: You can take a photo of old prescriptions or ID if you have them (optional).',
  validationError: 'Please enter the patient name and a valid 10-digit mobile number.',
  submitError: 'Could not submit right now. Please try again.',
  ageBrackets: {
    child: '0-12 Child',
    youth: '13-25 Youth',
    adult: '26-45 Adult',
    middle: '46-60 Mid',
    senior: '60+ Elder',
  },
  symptoms: {
    chest_pain: { title: 'Chest / Heart Pain', sub: 'Tightness, palpitation, breathlessness' },
    fever_cold: { title: 'Fever / Cold / Cough', sub: 'Body ache, chills, flu, weakness' },
    stomach: { title: 'Stomach / Acidity', sub: 'Belly pain, gas, vomiting, loose motion' },
    bone_joint: { title: 'Bone / Joint / Back', sub: 'Knee pain, fracture, sprain, swelling' },
    head_dizzy: { title: 'Headache / Dizzy', sub: 'Migraine, fainting, nerve weakness' },
    skin_rash: { title: 'Skin / Allergy', sub: 'Rash, itching, boils, redness' },
    eye_ent: { title: 'Eye / Ear / Throat', sub: 'Vision, earache, cold throat, hearing' },
    child_sick: { title: 'Child / Baby Care', sub: 'Child fever, vaccination, weakness' },
    women_care: { title: 'Women / Maternity', sub: 'Pregnancy check, period pain, gynec' },
    sugar_bp: { title: 'Sugar / High BP', sub: 'Diabetes, BP check, regular medicine' },
    dental: { title: 'Tooth / Gum Pain', sub: 'Toothache, swelling, gum bleeding' },
    emergency_cut: { title: 'Injury / Bleeding', sub: 'Deep cut, burn, accident, severe pain' },
  },
  upload: {
    title: 'UPLOAD DOCUMENTS',
    subtitle: 'Optional — Take photo of old prescription, report or ID',
    docTypeLabel: 'CHOOSE DOCUMENT TYPE',
    chooseFile: 'Tap to take photo or choose file',
    chooseHint: 'JPG, PNG, PDF, DOC supported',
    uploading: 'Uploading & syncing to kiosk...',
    uploadedCount: 'Uploaded files',
    syncing: 'Syncing uploaded files...',
    remove: 'Remove',
    doneTitle: 'ALL DONE!',
    doneDesc: 'Your registration is complete. Please proceed to the kiosk waiting area.',
    skipBtn: 'SKIP & FINISH',
    doneBtnPrefix: 'FINISH',
    privacyNote: 'Documents are safely stored for your assigned doctor only.',
    missingSession: 'Missing session ID. Please scan the QR code from the kiosk screen again.',
    docTypes: {
      prescription: 'Previous Prescription',
      insurance: 'Insurance / Health Card',
      id_proof: 'Gov ID (Aadhaar / PAN)',
      lab_report: 'Lab / Blood Report',
      xray: 'X-Ray / Scan / MRI',
      other: 'Other Paper',
    },
  },
};

const HI_COPY: MobileFormCopy = {
  title: 'आसान मरीज़ पंजीकरण',
  subtitle: 'मेडिवर्स अस्पताल — चित्र दबाएं या अपनी भाषा में बोलें',
  langLabel: 'अपनी भाषा चुनें',
  validBadge: '5 मिनट QR सक्रिय',
  checking: 'QR सत्र की जांच हो रही है...',
  expiredTitle: 'QR समय समाप्त',
  expiredDesc: 'यह 5 मिनट का QR कोड समाप्त हो गया है। कृपया कियोस्क स्क्रीन पर नया QR स्कैन करें।',
  stepBasic: '1. मरीज़ की जानकारी',
  stepIssue: '2. आपको क्या तकलीफ़ है?',
  stepExtra: '3. अन्य जानकारी और विभाग',
  fullNameLabel: 'मरीज़ का पूरा नाम *',
  fullNamePlaceholder: 'पूरा नाम लिखें (जैसे रमेश कुमार)',
  phoneLabel: '10 अंकों का मोबाइल नंबर *',
  phonePlaceholder: '10 अंकों का फ़ोन नंबर',
  ageLabel: 'उम्र (बॉक्स चुनें या लिखें)',
  agePlaceholder: 'साल',
  dobToggle: 'सही जन्म तारीख पता है? यहाँ दबाएं',
  dobLabel: 'जन्म तिथि (वैकल्पिक)',
  genderLabel: 'लिंग',
  genderMale: 'पुरुष',
  genderFemale: 'महिला',
  genderOther: 'अन्य',
  areaLabel: 'गाँव / इलाका / शहर (वैकल्पिक)',
  areaPlaceholder: 'गाँव, मोहल्ला या शहर का नाम लिखें',
  bloodGroupLabel: 'ब्लड ग्रुप (यदि पता हो)',
  bloodUnknown: 'पता नहीं',
  emergencyToggleTitle: 'तुरंत / गंभीर स्थिति',
  emergencyToggleDesc: 'तेज़ दर्द, ज़्यादा खून बहना, बेहोशी या सांस लेने में तकलीफ़ हो तो चालू करें',
  symptomSectionTitle: 'जहाँ दर्द या परेशानी है उसे दबाएं',
  symptomSectionHint: '1 या अधिक चित्र चुनें। हमारा सिस्टम अपने आप सही डॉक्टर और विभाग चुनेगा।',
  speakBtn: 'बोलकर बताएं',
  listeningBtn: 'सुन रहे हैं... रोकने के लिए दबाएं',
  complaintLabel: 'या अपने शब्दों में लिखें / बोलें',
  complaintPlaceholder: 'तकलीफ़ बताएं (जैसे 2 दिन से बुखार, सीने में दर्द, घुटने में दर्द)...',
  classifierCardTitle: 'स्मार्ट समस्या पहचान (क्लासिफायर)',
  classifierAnalyzing: 'आपकी समस्या की जांच हो रही है...',
  classifierHint: 'सही विभाग और डॉक्टर पाने के लिए ऊपर कोई चित्र दबाएं या अपनी परेशानी लिखें।',
  classifierDeptLabel: 'सुझाया गया विभाग',
  classifierDoctorLabel: 'ड्यूटी डॉक्टर',
  classifierUrgencyHigh: 'तुरंत प्राथमिकता',
  classifierUrgencyStd: 'सामान्य ओपीडी',
  deptLabel: 'अस्पताल विभाग',
  deptAutoOption: 'क्लासिफायर से अपने आप चुनें',
  deptAutoBadge: 'ऑटो पहचाना गया',
  submitBtn: 'जमा करें और आगे बढ़ें',
  submittingBtn: 'जमा हो रहा है...',
  footerHint: 'अगला कदम: यदि आपके पास पुराना पर्चा या पहचान पत्र है तो फोटो अपलोड कर सकते हैं (वैकल्पिक)।',
  validationError: 'कृपया मरीज़ का नाम और सही 10 अंकों का मोबाइल नंबर दर्ज करें।',
  submitError: 'अभी जमा नहीं हो सका। कृपया दोबारा प्रयास करें।',
  ageBrackets: {
    child: '0-12 बच्चा',
    youth: '13-25 युवा',
    adult: '26-45 वयस्क',
    middle: '46-60 मध्य',
    senior: '60+ बुजुर्ग',
  },
  symptoms: {
    chest_pain: { title: 'सीने / दिल में दर्द', sub: 'जकड़न, धड़कन, सांस फूलना' },
    fever_cold: { title: 'बुखार / सर्दी / खांसी', sub: 'बदन दर्द, ठंड, जुकाम, कमजोरी' },
    stomach: { title: 'पेट / गैस / उल्टी', sub: 'पेट दर्द, एसिडिटी, दस्त' },
    bone_joint: { title: 'हड्डी / जोड़ / कमर', sub: 'घुटने का दर्द, चोट, सूजन' },
    head_dizzy: { title: 'सिरदर्द / चक्कर', sub: 'माइग्रेन, चक्कर आना, कमजोरी' },
    skin_rash: { title: 'त्वचा / खुजली', sub: 'दाने, एलर्जी, फोड़े, लालपन' },
    eye_ent: { title: 'आँख / कान / गला', sub: 'कम दिखना, कान दर्द, गला खराब' },
    child_sick: { title: 'बच्चों की बीमारी', sub: 'बच्चे को बुखार, टीका, कमजोरी' },
    women_care: { title: 'महिला / गर्भावस्था', sub: 'गर्भ जांच, मासिक दर्द' },
    sugar_bp: { title: 'शुगर / बीपी जांच', sub: 'मधुमेह, हाई बीपी, नियमित दवा' },
    dental: { title: 'दाँत / मसूड़े का दर्द', sub: 'दाँत दर्द, सूजन, खून आना' },
    emergency_cut: { title: 'चोट / खून बहना', sub: 'गहरा घाव, जलना, दुर्घटना' },
  },
  upload: {
    title: 'दस्तावेज़ अपलोड करें',
    subtitle: 'वैकल्पिक — पुराने पर्चे, रिपोर्ट या पहचान पत्र की फोटो लें',
    docTypeLabel: 'कागज़ का प्रकार चुनें',
    chooseFile: 'फोटो लेने या फ़ाइल चुनने के लिए दबाएं',
    chooseHint: 'JPG, PNG, PDF, DOC मान्य हैं',
    uploading: 'अपलोड हो रहा है और कियोस्क से जुड़ रहा है...',
    uploadedCount: 'अपलोड की गई फ़ाइलें',
    syncing: 'फ़ाइलें लोड हो रही हैं...',
    remove: 'हटाएं',
    doneTitle: 'पूरा हुआ!',
    doneDesc: 'आपका पंजीकरण पूरा हो गया है। कृपया प्रतीक्षा क्षेत्र में जाएं।',
    skipBtn: 'छोड़ें और समाप्त करें',
    doneBtnPrefix: 'पूर्ण करें',
    privacyNote: 'आपके दस्तावेज़ केवल आपके डॉक्टर के लिए सुरक्षित रखे जाते हैं।',
    missingSession: 'सेशन नंबर नहीं मिला। कृपया कियोस्क पर नया QR फिर से स्कैन करें।',
    docTypes: {
      prescription: 'पुराना डॉक्टर पर्चा',
      insurance: 'बीमा / आयुष्मान कार्ड',
      id_proof: 'पहचान पत्र (आधार / पैन)',
      lab_report: 'खून / लैब रिपोर्ट',
      xray: 'एक्स-रे / स्कैन',
      other: 'अन्य कागज़',
    },
  },
};

const BN_COPY: MobileFormCopy = {
  ...EN_COPY,
  title: 'সহজ রোগী নিবন্ধন',
  subtitle: 'মেডিভার্স হাসপাতাল — ছবিতে চাপ দিন বা আপনার ভাষায় বলুন',
  langLabel: 'আপনার ভাষা বেছে নিন',
  validBadge: '5 মিনিট QR সক্রিয়',
  stepBasic: '1. রোগীর তথ্য',
  stepIssue: '2. আপনার কী সমস্যা হয়েছে?',
  stepExtra: '3. অতিরিক্ত তথ্য ও বিভাগ',
  fullNameLabel: 'রোগীর পুরো নাম *',
  fullNamePlaceholder: 'পুরো নাম লিখুন',
  phoneLabel: '10 সংখ্যার মোবাইল নম্বর *',
  phonePlaceholder: '10 সংখ্যার ফোন নম্বর',
  ageLabel: 'বয়স (বক্সে চাপ দিন বা লিখুন)',
  agePlaceholder: 'বছর',
  genderLabel: 'লিঙ্গ',
  genderMale: 'পুরুষ',
  genderFemale: 'মহিলা',
  genderOther: 'অন্যান্য',
  areaLabel: 'গ্রাম / এলাকা / শহর (ঐচ্ছিক)',
  areaPlaceholder: 'গ্রাম বা এলাকার নাম লিখুন',
  emergencyToggleTitle: 'জরুরি / গুরুতর অবস্থা',
  emergencyToggleDesc: 'তীব্র ব্যথা, রক্তপাত বা শ্বাসকষ্ট হলে চালু করুন',
  symptomSectionTitle: 'যে সমস্যা হচ্ছে সেই ছবিতে চাপ দিন',
  speakBtn: 'মুখে বলুন',
  listeningBtn: 'শুনছি... থামাতে চাপ দিন',
  classifierCardTitle: 'স্মার্ট সমস্যা শনাক্তকরণ',
  classifierDeptLabel: 'প্রস্তাবিত বিভাগ',
  classifierDoctorLabel: 'কর্তব্যরত ডাক্তার',
  submitBtn: 'জমা দিন ও এগিয়ে যান',
  ageBrackets: {
    child: '0-12 শিশু',
    youth: '13-25 যুব',
    adult: '26-45 প্রাপ্তবয়স্ক',
    middle: '46-60 মধ্যবয়স্ক',
    senior: '60+ প্রবীণ',
  },
  symptoms: {
    chest_pain: { title: 'বুক / হার্ট ব্যথা', sub: 'শ্বাসকষ্ট, বুক ধড়ফড়' },
    fever_cold: { title: 'জ্বর / সর্দি / কাশি', sub: 'গা ব্যথা, দুর্বলতা' },
    stomach: { title: 'পেট / গ্যাস / বমি', sub: 'পেট ব্যথা, অম্বল, পাতলা পায়খানা' },
    bone_joint: { title: 'হাড় / গাঁট / কোমর', sub: 'হাঁটু ব্যথা, ফোলা, মচকানো' },
    head_dizzy: { title: 'মাথাব্যথা / মাথা ঘোরা', sub: 'মাইগ্রেন, দুর্বলতা' },
    skin_rash: { title: 'ত্বক / চুলকানি', sub: 'র‍্যাশ, অ্যালার্জি, ফোঁড়া' },
    eye_ent: { title: 'চোখ / কান / গলা', sub: 'দৃষ্টি, কান ব্যথা, গলা ব্যথা' },
    child_sick: { title: 'শিশু চিকিৎসা', sub: 'শিশুর জ্বর, দুর্বলতা' },
    women_care: { title: 'নারী / প্রসূতি', sub: 'গর্ভাবস্থা, স্ত্রীরোগ' },
    sugar_bp: { title: 'সুগার / প্রেশার', sub: 'ডায়াবেটিস, উচ্চ রক্তচাপ' },
    dental: { title: 'দাঁত / মাড়ি ব্যথা', sub: 'দাঁতে ব্যথা, ফোলা' },
    emergency_cut: { title: 'আঘাত / রক্তপাত', sub: 'কাটা, পোড়া, দুর্ঘটনা' },
  },
  upload: {
    ...EN_COPY.upload,
    title: 'কাগজপত্র আপলোড করুন',
    chooseFile: 'ছবি তুলুন বা ফাইল বাছুন',
    doneTitle: 'সম্পন্ন হয়েছে!',
    skipBtn: 'এড়িয়ে যান ও শেষ করুন',
  },
};

const TA_COPY: MobileFormCopy = {
  ...EN_COPY,
  title: 'எளிய நோயாளி பதிவு',
  subtitle: 'மெடிவர்ஸ் மருத்துவமனை — படத்தைத் தொடவும் அல்லது பேசவும்',
  langLabel: 'உங்கள் மொழியைத் தேர்ந்தெடுக்கவும்',
  validBadge: '5 நிமிட QR செயலில்',
  stepBasic: '1. நோயாளி விவரம்',
  stepIssue: '2. என்ன உடல்நலப் பிரச்சனை?',
  fullNameLabel: 'முழுப் பெயர் *',
  phoneLabel: '10 இலக்க கைபேசி எண் *',
  ageLabel: 'வயது',
  genderLabel: 'பாலினம்',
  genderMale: 'ஆண்',
  genderFemale: 'பெண்',
  genderOther: 'மற்றவை',
  speakBtn: 'பேசிச் சொல்லுங்கள்',
  classifierCardTitle: 'ஸ்மார்ட் நோய் வகைப்படுத்தி',
  submitBtn: 'சமர்ப்பித்து தொடரவும்',
  symptoms: {
    chest_pain: { title: 'நெஞ்சு / இதய வலி', sub: 'மூச்சுத் திணறல், படபடப்பு' },
    fever_cold: { title: 'காய்ச்சல் / சளி / இருமல்', sub: 'உடல் வலி, சோர்வு' },
    stomach: { title: 'வயிறு / அஜீரணம்', sub: 'வயிற்று வலி, வாந்தி' },
    bone_joint: { title: 'எலும்பு / மூட்டு வலி', sub: 'முழங்கால், முதுகு வலி' },
    head_dizzy: { title: 'தலைவலி / மயக்கம்', sub: 'தலைச்சுற்றல், பலவீனம்' },
    skin_rash: { title: 'தோல் / அரிப்பு', sub: 'தடிப்பு, அலர்ஜி' },
    eye_ent: { title: 'கண் / காது / தொண்டை', sub: 'பார்வை, காது வலி' },
    child_sick: { title: 'குழந்தை நலம்', sub: 'குழந்தை காய்ச்சல்' },
    women_care: { title: 'மகளிர் நலம்', sub: 'கர்ப்பம், மாதவிடாய்' },
    sugar_bp: { title: 'சர்க்கரை / இரத்த அழுத்தம்', sub: 'தினசரி மருந்து' },
    dental: { title: 'பல் / ஈறு வலி', sub: 'பல் வலி, வீக்கம்' },
    emergency_cut: { title: 'காயம் / இரத்தப்போக்கு', sub: 'அவசர சிகிச்சை' },
  },
};

const TE_COPY: MobileFormCopy = {
  ...EN_COPY,
  title: 'సులభమైన రోగి నమోదు',
  subtitle: 'మెడివర్స్ ఆసుపత్రి — చిత్రాన్ని తాకండి లేదా మాట్లాడండి',
  langLabel: 'మీ భాషను ఎంచుకోండి',
  validBadge: '5 నిమిషాల QR',
  stepBasic: '1. రోగి వివరాలు',
  stepIssue: '2. మీకు ఏమి సమస్య ఉంది?',
  fullNameLabel: 'పూర్తి పేరు *',
  phoneLabel: '10 అంకెల మొబైల్ నంబర్ *',
  ageLabel: 'వయస్సు',
  genderLabel: 'లింగం',
  genderMale: 'పురుషుడు',
  genderFemale: 'స్త్రీ',
  genderOther: 'ఇతర',
  speakBtn: 'మాట్లాడి చెప్పండి',
  classifierCardTitle: 'స్మార్ట్ సమస్య వర్గీకరణ',
  submitBtn: 'సమర్పించి కొనసాగండి',
  symptoms: {
    chest_pain: { title: 'ఛాతీ / గుండె నొప్పి', sub: 'ఊపిరి ఆడకపోవడం' },
    fever_cold: { title: 'జ్వరం / జలుబు / దగ్గు', sub: 'ఒళ్ళు నొప్పులు' },
    stomach: { title: 'కడుపు నొప్పి / గ్యాస్', sub: 'వాంతులు, విరేచనాలు' },
    bone_joint: { title: 'ఎముక / కీళ్ళ నొప్పి', sub: 'మోకాలు, నడుము నొప్పి' },
    head_dizzy: { title: 'తలనొప్పి / తలతిరుగుడు', sub: 'మైగ్రేన్, నీరసం' },
    skin_rash: { title: 'చర్మం / దురద', sub: 'దద్దుర్లు, అలెర్జీ' },
    eye_ent: { title: 'కన్ను / చెవి / గొంతు', sub: 'చూపు, చెవి నొప్పి' },
    child_sick: { title: 'పిల్లల ఆరోగ్యం', sub: 'పిల్లలకు జ్వరం' },
    women_care: { title: 'మహిళా వైద్యం', sub: 'గర్భధారణ పరీక్ష' },
    sugar_bp: { title: 'షుగర్ / బిపి పరీక్ష', sub: 'మందులు' },
    dental: { title: 'దంత / చిగుళ్ళ నొప్పి', sub: 'పంటి నొప్పి, వాపు' },
    emergency_cut: { title: 'గాయం / రక్తస్రావం', sub: 'అత్యవసర చికిత్స' },
  },
};

const MR_COPY: MobileFormCopy = {
  ...EN_COPY,
  title: 'सोपी रुग्ण नोंदणी',
  subtitle: 'मेडिव्हर्स हॉस्पिटल — चित्र निवडा किंवा बोला',
  langLabel: 'तुमची भाषा निवडा',
  validBadge: '5 मिनिटे QR सक्रिय',
  stepBasic: '1. रुग्णाची माहिती',
  stepIssue: '2. तुम्हाला काय त्रास होत आहे?',
  fullNameLabel: 'रुग्णाचे पूर्ण नाव *',
  phoneLabel: '10 अंकी मोबाईल नंबर *',
  ageLabel: 'वय',
  genderLabel: 'लिंग',
  genderMale: 'पुरुष',
  genderFemale: 'महिला',
  genderOther: 'इतर',
  speakBtn: 'बोलून सांगा',
  classifierCardTitle: 'स्मार्ट आजार वर्गीकरण',
  submitBtn: 'सबमिट करा व पुढे जा',
  symptoms: {
    chest_pain: { title: 'छातीत / हृदयात दुखणे', sub: 'दम लागणे, धडधड' },
    fever_cold: { title: 'ताप / सर्दी / खोकला', sub: 'अंगदुखी, थकवा' },
    stomach: { title: 'पोटदुखी / आम्लपित्त', sub: 'गॅस, उलट्या, जुलाब' },
    bone_joint: { title: 'हाडे / सांधे / कंबर', sub: 'गुडघेदुखी, सूज' },
    head_dizzy: { title: 'डोकेदुखी / चक्कर', sub: 'अशक्तपणा, मायग्रेन' },
    skin_rash: { title: 'त्वचा / खाज सुटणे', sub: 'पुरळ, ऍलर्जी' },
    eye_ent: { title: 'डोळे / कान / घसा', sub: 'दृष्टी, कानदुखी' },
    child_sick: { title: 'लहान मुले', sub: 'मुलांचा ताप, तपासणी' },
    women_care: { title: 'महिला / प्रसूती', sub: 'गर्भारपण तपासणी' },
    sugar_bp: { title: 'मधुमेह / बीपी', sub: 'नियमित औषध व तपासणी' },
    dental: { title: 'दात / हिरड्या दुखणे', sub: 'दातदुखी, सूज' },
    emergency_cut: { title: 'जखम / रक्तस्त्राव', sub: 'तातडीची मदत' },
  },
};

const GU_COPY: MobileFormCopy = {
  ...EN_COPY,
  title: 'સરળ દર્દી નોંધણી',
  subtitle: 'મેડિવર્સ હોસ્પિટલ — ચિત્ર દબાવો અથવા બોલો',
  langLabel: 'તમારી ભાષા પસંદ કરો',
  validBadge: '5 મિનિટ QR સક્રિય',
  stepBasic: '1. દર્દીની માહિતી',
  stepIssue: '2. તમને શું તકલીફ છે?',
  fullNameLabel: 'પૂરું નામ *',
  phoneLabel: '10 અંકનો મોબાઇલ નંબર *',
  ageLabel: 'ઉંમર',
  genderLabel: 'જાતિ',
  genderMale: 'પુરુષ',
  genderFemale: 'સ્ત્રી',
  genderOther: 'અન્ય',
  speakBtn: 'બોલીને જણાવો',
  classifierCardTitle: 'સ્માર્ટ રોગ વર્ગીકરણ',
  submitBtn: 'સબમિટ કરો અને આગળ વધો',
  symptoms: HI_COPY.symptoms,
};

const PA_COPY: MobileFormCopy = {
  ...EN_COPY,
  title: 'ਆਸਾਨ ਮਰੀਜ਼ ਰਜਿਸਟ੍ਰੇਸ਼ਨ',
  subtitle: 'ਮੇਡੀਵਰਸ ਹਸਪਤਾਲ — ਤਸਵੀਰ ਚੁਣੋ ਜਾਂ ਬੋਲੋ',
  langLabel: 'ਆਪਣੀ ਭਾਸ਼ਾ ਚੁਣੋ',
  validBadge: '5 ਮਿੰਟ QR ਸਰਗਰਮ',
  stepBasic: '1. ਮਰੀਜ਼ ਦੀ ਜਾਣਕਾਰੀ',
  stepIssue: '2. ਤੁਹਾਨੂੰ ਕੀ ਤਕਲੀਫ਼ ਹੈ?',
  fullNameLabel: 'ਮਰੀਜ਼ ਦਾ ਪੂਰਾ ਨਾਮ *',
  phoneLabel: '10 ਅੰਕਾਂ ਦਾ ਮੋਬਾਈਲ ਨੰਬਰ *',
  ageLabel: 'ਉਮਰ',
  genderLabel: 'ਲਿੰਗ',
  genderMale: 'ਮਰਦ',
  genderFemale: 'ਔਰਤ',
  genderOther: 'ਹੋਰ',
  speakBtn: 'ਬੋਲ ਕੇ ਦੱਸੋ',
  classifierCardTitle: 'ਸਮਾਰਟ ਸਮੱਸਿਆ ਪਛਾਣ',
  submitBtn: 'ਜਮ੍ਹਾਂ ਕਰੋ ਅਤੇ ਅੱਗੇ ਵਧੋ',
  symptoms: HI_COPY.symptoms,
};

const UR_COPY: MobileFormCopy = {
  ...EN_COPY,
  title: 'آسان مریض رجسٹریشن',
  subtitle: 'میڈی ورس ہسپتال — تصویر دبائیں یا بولیں',
  langLabel: 'اپنی زبان منتخب کریں',
  validBadge: '5 منٹ QR فعال',
  stepBasic: '1. مریض کی تفصیلات',
  stepIssue: '2. آپ کو کیا تکلیف ہے؟',
  fullNameLabel: 'مریض کا پورا نام *',
  phoneLabel: '10 ہندسوں کا موبائل نمبر *',
  ageLabel: 'عمر',
  genderLabel: 'جنس',
  genderMale: 'مرد',
  genderFemale: 'عورت',
  genderOther: 'دیگر',
  speakBtn: 'بول کر بتائیں',
  classifierCardTitle: 'اسمارٹ مسئلہ درجہ بندی',
  submitBtn: 'جمع کرائیں اور آگے بڑھیں',
  symptoms: EN_COPY.symptoms,
};

const KN_COPY: MobileFormCopy = {
  ...EN_COPY,
  title: 'ಸುಲಭ ರೋಗಿ ನೋಂದಣಿ',
  subtitle: 'ಮೆಡಿವರ್ಸ್ ಆಸ್ಪತ್ರೆ — ಚಿತ್ರ ಒತ್ತಿ ಅಥವಾ ಮಾತನಾಡಿ',
  langLabel: 'ನಿಮ್ಮ ಭಾಷೆ ಆಯ್ಕೆಮಾಡಿ',
  validBadge: '5 ನಿಮಿಷ QR ಸಕ್ರಿಯ',
  stepBasic: '1. ರೋಗಿಯ ವಿವರಗಳು',
  stepIssue: '2. ನಿಮಗೆ ಏನು ಸಮಸ್ಯೆ ಇದೆ?',
  fullNameLabel: 'ಪೂರ್ಣ ಹೆಸರು *',
  phoneLabel: '10 ಅಂಕಿಯ ಮೊಬೈಲ್ ಸಂಖ್ಯೆ *',
  ageLabel: 'ವಯಸ್ಸು',
  genderLabel: 'ಲಿಂಗ',
  genderMale: 'ಪುರುಷ',
  genderFemale: 'ಮಹಿಳೆ',
  genderOther: 'ಇತರೆ',
  speakBtn: 'ಮಾತನಾಡಿ ತಿಳಿಸಿ',
  classifierCardTitle: 'ಸ್ಮಾರ್ಟ್ ಸಮಸ್ಯೆ ವರ್ಗೀಕರಣ',
  submitBtn: 'ಸಲ್ಲಿಸಿ ಮತ್ತು ಮುಂದುವರಿಸಿ',
  symptoms: EN_COPY.symptoms,
};

const ML_COPY: MobileFormCopy = {
  ...EN_COPY,
  title: 'ലളിതമായ രോഗി രജിസ്ട്രേഷൻ',
  subtitle: 'മെഡിവേഴ്സ് ഹോസ്പിറ്റൽ — ചിത്രം തൊടുക അല്ലെങ്കിൽ സംസാരിക്കുക',
  langLabel: 'നിങ്ങളുടെ ഭാഷ തിരഞ്ഞെടുക്കുക',
  validBadge: '5 മിനിറ്റ് QR സജീവം',
  stepBasic: '1. രോഗിയുടെ വിവരങ്ങൾ',
  stepIssue: '2. നിങ്ങൾക്ക് എന്താണ് അസുഖം?',
  fullNameLabel: 'പൂർണ്ണ നാമം *',
  phoneLabel: '10 അക്ക മൊബൈൽ നമ്പർ *',
  ageLabel: 'വയസ്സ്',
  genderLabel: 'ലിംഗം',
  genderMale: 'പുരുഷൻ',
  genderFemale: 'സ്ത്രീ',
  genderOther: 'മറ്റുള്ളവ',
  speakBtn: 'സംസാരിച്ച് പറയുക',
  classifierCardTitle: 'സ്മാർട്ട് രോഗ വർഗ്ഗീകരണം',
  submitBtn: 'സമർപ്പിച്ച് തുടരുക',
  symptoms: EN_COPY.symptoms,
};

export const MOBILE_FORM_I18N: Record<Language, MobileFormCopy> = {
  EN: EN_COPY,
  HI: HI_COPY,
  BN: BN_COPY,
  SAT: HI_COPY,
  KVN: HI_COPY,
  HOC: HI_COPY,
  UNW: HI_COPY,
  TA: TA_COPY,
  TE: TE_COPY,
  MR: MR_COPY,
  GU: GU_COPY,
  UR: UR_COPY,
  KN: KN_COPY,
  ML: ML_COPY,
  PA: PA_COPY,
};

export function getMobileFormCopy(lang: Language | string): MobileFormCopy {
  const key = String(lang || 'EN').toUpperCase() as Language;
  return MOBILE_FORM_I18N[key] || EN_COPY;
}
