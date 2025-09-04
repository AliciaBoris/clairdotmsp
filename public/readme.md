# 🏫 Multi-School Management Portal

A Node.js + MySQL powered portal for managing multiple schools.  
It includes dashboards for schools, students, and administrators, with features for fee management, reports, and messaging.

---

## ✨ Features

### School Dashboard
- Register/Login schools.
- Set school fees per term and per year.
- Record payments for individual students.
- Manage student data (upload via CSV or manually add).
- View total collected fees.

### Student Dashboard
- Student login using name + date of birth.
- View academic reports.
- View fee summary and balance status.
- Pay school fees online (integrated with Paystack).
- Send messages to school admin.

### Admin Dashboard
- View and manage schools.
- Activate/deactivate subscriptions.
- Manage SMS balance and notifications.
- Monitor student messages.

---

## 🛠️ Tech Stack

- **Backend:** Node.js (Express.js)
- **Database:** MySQL (via mysql2)
- **Frontend:** HTML, CSS, Vanilla JS
- **Auth:** Bcrypt.js for password hashing
- **File Uploads:** Multer (for student passport uploads & CSV import)
- **Payments:** Paystack API integration
- **Other:** PM2 + Nginx for production deployment

---

## 🚀 Getting Started

### 1. Clone the repo
```bash
git clone https://aliciaboris.github.io/schoolportal/
cd school-portal
