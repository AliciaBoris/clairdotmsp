// server.js
const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const path = require('path');
const db = require('./config/db'); // mysql2 connection (callback style)
const csv = require('csv-parser');
const fs = require('fs');


const app = express();
const PORT = 5500;

// ====== CONFIG ======
const ADMIN_SECRET = process.env.ADMIN_SECRET || 'supersecretadmin';

// Middleware
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use(cors({
  origin: ['http://127.0.0.1:5500', 'http://localhost:5500', 'http://127.0.0.1:5501'],
  credentials: true
}));

// Serve static files (HTML, CSS, JS) from "public" folder
app.use(express.static(path.join(__dirname, "public")));


// Multer storage setup for passport uploads
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, 'uploads/passports');
    },
    filename: (req, file, cb) => {
        cb(null, Date.now() + path.extname(file.originalname)); // unique filename
    }
});
const upload = multer({ storage: storage });

app.use('/uploads', express.static(path.join(__dirname, 'uploads')));


// 📌 Upload & parse students file
app.post('/students/upload', upload.single('studentFile'), (req, res) => {
  const schoolId = req.body.schoolId;
  if (!schoolId) return res.status(400).json({ message: "Missing schoolId" });

  const filePath = req.file.path;
  let insertedCount = 0;

  const results = [];

  fs.createReadStream(filePath)
    .pipe(csv())
    .on('data', (row) => {
      // Expecting CSV columns: name, gender, class, dob, guardian_contact, fee_status, etc.
      results.push([
        schoolId,
        row.name,
        row.gender,
        row.class,
        row.dob,
        row.guardian_contact,
        row.fee_status
      ]);
    })
    .on('end', () => {
      if (results.length === 0) {
        return res.status(400).json({ message: "CSV file empty or invalid" });
      }

      const sql = `
        INSERT INTO students (school_id, name, gender, class, dob, guardian_contact, fee_status)
        VALUES ?
      `;

      db.query(sql, [results], (err, result) => {
        fs.unlinkSync(filePath); // delete uploaded file
        if (err) {
          console.error("DB insert error:", err);
          return res.status(500).json({ message: "DB insert failed" });
        }
        res.json({ message: "Upload successful", inserted: result.affectedRows });
      });
    });
});

// ====== HELPERS ======
function todaySqlDate() {
  const d = new Date();
  const pad = (n) => (n < 10 ? '0' + n : n);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function addDaysSql(startDateStr, days) {
  const d = startDateStr ? new Date(startDateStr) : new Date();
  d.setDate(d.getDate() + Number(days || 0));
  const pad = (n) => (n < 10 ? '0' + n : n);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function requireAdmin(req, res, next) {
  const token = req.headers['x-admin-secret'];
  if (token !== ADMIN_SECRET) return res.status(401).json({ error: 'Unauthorized (admin)' });
  next();
}
function computeStatus(row) {
  const today = new Date(todaySqlDate());
  const end = row.subscription_end ? new Date(row.subscription_end) : null;
  if (!row.is_active) return 'INACTIVE';
  if (!end) return 'ACTIVE'; // active but no end date set
  return end >= today ? 'ACTIVE' : 'EXPIRED';
}

// ====== SCHOOLS (PUBLIC / ADMIN-ASSISTED) ======

// Create a new school (signup) — password hashed; default not active until admin/payment
app.post('/schools', (req, res) => {
  const { name, email, password } = req.body || {};
  if (!name || !email || !password) {
    return res.status(400).json({ success: false, message: 'All fields (name, email, password) are required' });
  }
  bcrypt.hash(password, 10, (err, hashed) => {
    if (err) return res.status(500).json({ success: false, message: 'Server error' });
    const sql = `
      INSERT INTO schools (name, email, password, is_active, subscription_start, subscription_end)
      VALUES (?, ?, ?, 0, NULL, NULL)
    `;
    db.query(sql, [name, email, hashed], (dbErr, result) => {
      if (dbErr) {
        if (dbErr.code === 'ER_DUP_ENTRY') {
          return res.status(409).json({ success: false, message: 'Email already exists' });
        }
        console.error('DB error:', dbErr);
        return res.status(500).json({ success: false, message: 'Database error' });
      }
      return res.status(201).json({ success: true, schoolId: result.insertId });
    });
  });
});

// Login — allowed only if active & not expired

app.post('/school-login', (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) {
    return res.status(400).json({ success: false, message: 'Email and password are required' });
  }

  const sql = 'SELECT id, name, email, password, is_active, subscription_start, subscription_end FROM schools WHERE email = ? LIMIT 1';
  db.query(sql, [email], (err, results) => {
    if (err) {
      console.error("DB error during login:", err);
      return res.status(500).json({ success: false, message: 'Server error' });
    }

    if (!results || results.length === 0) {
      return res.status(401).json({ success: false, message: 'Invalid credentials' });
    }

    const school = results[0];

    // Compare password hash
    bcrypt.compare(password, school.password, (cmpErr, match) => {
      if (cmpErr) {
        console.error("Bcrypt error:", cmpErr);
        return res.status(500).json({ success: false, message: 'Server error' });
      }
      if (!match) {
        return res.status(401).json({ success: false, message: 'Invalid credentials' });
      }

      // Subscription check
      const status = computeStatus(school);
      if (status !== 'ACTIVE') {
        const reason = school.is_active ? 'Subscription expired' : 'Account inactive';
        return res.status(402).json({
          success: false,
          message: `${reason}. Please renew your subscription.`,
          status
        });
      }

      // Always return the correct schoolId + schoolName
      return res.json({
        success: true,
        schoolId: school.id,
        schoolName: school.name,
        email: school.email
      });
    });
  });
});

app.get('/schools/:id/subscription', (req, res) => {
  const { id } = req.params;

  const sql = 'SELECT is_active, subscription_start, subscription_end FROM schools WHERE id = ?';
  db.query(sql, [id], (err, rows) => {
    if (err) {
      console.error('Error fetching subscription:', err);
      return res.status(500).json({ error: 'Failed to fetch subscription' });
    }

    if (!rows || rows.length === 0) {
      return res.status(404).json({ error: 'School not found' });
    }

    const { is_active, subscription_start, subscription_end } = rows[0];

    // calculate status
    let status = 'INACTIVE';
    if (is_active) {
      if (subscription_end) {
        const today = new Date();
        const end = new Date(subscription_end);
        status = end >= today ? 'ACTIVE' : 'EXPIRED';
      } else {
        status = 'ACTIVE'; // active but no end date
      }
    }

    res.json({ subscription_start, subscription_end, status });
  });
});


// List schools (for admin list view or your existing admin page)
app.get('/schools', (req, res) => {
  const sql = 'SELECT id, name, email, is_active, subscription_start, subscription_end, created_at FROM schools ORDER BY id DESC';
  db.query(sql, (err, results) => {
    if (err) return res.status(500).json({ success: false, message: 'Database error' });
    res.json(results);
  });
});



// Delete school (admin or your internal use)
app.delete('/schools/:id', requireAdmin, (req, res) => {
  const id = req.params.id;
  const sql = 'DELETE FROM schools WHERE id = ?';
  db.query(sql, [id], (err, result) => {
    if (err) return res.status(500).json({ error: 'DB error' });
    if (result.affectedRows === 0) return res.status(404).json({ error: 'School not found' });
    res.json({ success: true });
  });
});

// GET student's reports
// GET /students/:id/reports
app.get('/students/:id/reports', (req, res) => {
  const studentId = req.params.id;
  const sql = 'SELECT id, title, file_url, created_at FROM student_reports WHERE student_id = ? ORDER BY created_at DESC';
  db.query(sql, [studentId], (err, rows) => {
    if (err) {
      console.error('Error fetching reports:', err);
      return res.status(500).json({ error: 'Database error' });
    }
    // ensure file_url is returned as-is (frontend will prefix API_BASE when needed)
    res.json(rows || []);
  });
});

// POST a message from a student to admin
// POST /students/:id/messages  { message }
app.post('/students/:id/messages', (req, res) => {
  const studentId = req.params.id;
  const message = (req.body && req.body.message) ? req.body.message.trim() : '';
  if (!message) return res.status(400).json({ message: 'Message is required' });

  // find school_id for student (so admin knows which school)
  db.query('SELECT school_id FROM students WHERE id = ? LIMIT 1', [studentId], (err, rows) => {
    if (err) {
      console.error('Error finding student school:', err);
      return res.status(500).json({ message: 'Database error' });
    }
    if (!rows || rows.length === 0) return res.status(404).json({ message: 'Student not found' });
    const schoolId = rows[0].school_id;
    const sql = 'INSERT INTO student_messages (student_id, school_id, message) VALUES (?, ?, ?)';
    db.query(sql, [studentId, schoolId, message], (err2, result) => {
      if (err2) {
        console.error('Error inserting message:', err2);
        return res.status(500).json({ message: 'Database error' });
      }
      res.status(201).json({ message: 'Message sent', id: result.insertId });
    });
  });
});

// GET school events for calendar
// GET /schools/:id/events
app.get('/schools/:id/events', (req, res) => {
  const schoolId = req.params.id;
  const sql = 'SELECT id, title, description, DATE(event_date) AS event_date FROM school_events WHERE school_id = ? ORDER BY event_date ASC';
  db.query(sql, [schoolId], (err, rows) => {
    if (err) {
      console.error('Error fetching events:', err);
      return res.status(500).json({ error: 'Database error' });
    }
    res.json(rows || []);
  });
});

// ADMIN: create an event for a school
// POST /admin/schools/:id/events  { title, description, event_date } - requires X-Admin-Secret header
app.post('/admin/schools/:id/events', requireAdmin, (req, res) => {
  const schoolId = req.params.id;
  const { title, description, event_date } = req.body || {};
  if (!title || !event_date) return res.status(400).json({ error: 'title and event_date are required' });
  const sql = 'INSERT INTO school_events (school_id, title, description, event_date) VALUES (?, ?, ?, ?)';
  db.query(sql, [schoolId, title, description || '', event_date], (err, result) => {
    if (err) {
      console.error('Error inserting event:', err);
      return res.status(500).json({ error: 'Database error' });
    }
    res.status(201).json({ success: true, id: result.insertId });
  });
});

// Admin can read all messages for a school
app.get('/admin/schools/:id/messages', requireAdmin, (req, res) => {
  const schoolId = req.params.id;
  const sql = 'SELECT id, student_id, message, created_at FROM student_messages WHERE school_id = ? ORDER BY created_at DESC';
  db.query(sql, [schoolId], (err, results) => {
    if (err) {
      console.error("Error fetching messages:", err);
      return res.status(500).json({ error: 'Database error' });
    }
    res.json(results);
  });
});

// GET /schools/:id/contacts?format=csv&country=NG
app.get('/schools/:id/contacts', (req, res) => {
  const schoolId = req.params.id;
  const format = (req.query.format || '').toLowerCase(); // 'csv' for csv download
  const country = (req.query.country || '').toUpperCase(); // optional, e.g. 'NG'

  if (!schoolId) return res.status(400).json({ error: 'schoolId required' });

  const sql = `SELECT guardian_contact, parents_phone FROM students WHERE school_id = ?`;
  db.query(sql, [schoolId], (err, rows) => {
    if (err) {
      console.error('Error fetching contacts:', err);
      return res.status(500).json({ error: 'Database error' });
    }

    // extract phones
    const phones = [];
    (rows || []).forEach(r => {
      ['guardian_contact','parents_phone'].forEach(key => {
        if (r[key]) {
          // split common separators (commas, semicolons, spaces, slashes, pipes)
          const parts = String(r[key]).split(/[\s,;|\/]+/);
          parts.forEach(p => {
            const cleaned = String(p || '').trim().replace(/[^\d+]/g, ''); // keep digits and + 
            if (cleaned) phones.push(cleaned);
          });
        }
      });
    });

    // normalization helper (lightweight)
    function normalizePhone(raw) {
      if (!raw) return null;
      let p = String(raw).trim();
      // already plus-prefixed -> return as-is (but remove non-digits except +)
      p = p.replace(/[^\d+]/g, '');
      if (p.startsWith('+')) return p;
      // example normalization for NG if requested: 0xxxxxxxxxx -> +234xxxxxxxxxx
      if (country === 'NG') {
        if (p.length === 11 && p.startsWith('0')) {
          return '+234' + p.slice(1);
        }
        if (p.length === 10) { // maybe missing leading zero
          return '+234' + p;
        }
      }
      // fallback: return digits-only (no +)
      return p;
    }

    const normalized = phones
      .map(normalizePhone)
      .filter(Boolean);

    // dedupe while preserving order
    const unique = [];
    const seen = new Set();
    normalized.forEach(n => {
      if (!seen.has(n)) { seen.add(n); unique.push(n); }
    });

    if (format === 'csv') {
      // return CSV
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename=school_${schoolId}_contacts.csv`);
      // simple CSV with header
      res.send('phone\n' + unique.map(x => `"${x}"`).join('\n'));
      return;
    }

    res.json({ count: unique.length, numbers: unique });
  });
});

const axios = require('axios');

// helper: normalize Nigerian number
function normalizeNG(num) {
  let p = String(num || '').replace(/\D/g, '');
  if (!p) return null;

  // Remove leading zeros
  if (p.startsWith('0')) p = p.slice(1);
  if (p.startsWith('234')) return '+' + p;
  if (p.length === 10) return '+234' + p; // e.g. 7012345678
  if (p.length === 11 && num.startsWith('0')) return '+234' + p.slice(1);
  return '+234' + p; // fallback
}

// ✅ GET contacts (already deduped + normalized)
app.get('/schools/:id/contacts', (req, res) => {
  const schoolId = req.params.id;
  db.query(`SELECT guardian_contact, parents_phone FROM students WHERE school_id=?`, [schoolId], (err, rows) => {
    if (err) return res.status(500).json({ error: 'DB error' });

    const numbers = [];
    (rows || []).forEach(r => {
      ['guardian_contact','parents_phone'].forEach(k => {
        if (r[k]) {
          const parts = String(r[k]).split(/[\s,;|\/]+/);
          parts.forEach(p => {
            const n = normalizeNG(p);
            if (n) numbers.push(n);
          });
        }
      });
    });

    // dedupe
    const unique = [...new Set(numbers)];
    res.json({ count: unique.length, numbers: unique });
  });
});

// ✅ POST: send bulk SMS via Termii
// body: { message: "Hello parents", numbers: ["+23480123...", "+23470123..."] }
app.post('/schools/:id/send-sms', (req, res) => {
  const schoolId = req.params.id;
  const { message, numbers } = req.body;
  const cost = numbers.length; // 1 unit per SMS

  // First check balance
  db.query('SELECT sms_balance FROM schools WHERE id=?', [schoolId], (err, rows) => {
    if (err) return res.status(500).json({ error: 'Database error' });
    if (!rows.length) return res.status(404).json({ error: 'School not found' });

    const balance = rows[0].sms_balance;
    if (balance < cost) {
      return res.status(402).json({ error: 'Insufficient SMS balance' });
    }

    // ✅ Call Termii API here to send SMS
    // (pseudo-code)
    /*
    await fetch('https://api.ng.termii.com/api/sms/send', {
       method:'POST',
       headers:{'Content-Type':'application/json'},
       body: JSON.stringify({ to: numbers, sms: message, from:'School', api_key:TERMII_API_KEY })
    })
    */

    // Deduct balance
    db.query('UPDATE schools SET sms_balance = sms_balance - ? WHERE id=?',
      [cost, schoolId],
      (err2) => {
        if (err2) return res.status(500).json({ error: 'Database error updating balance' });
        res.json({ success: true, message: `Sent ${cost} SMS, balance deducted` });
      });
  });
});


// Admin or payment webhook credits SMS units
app.post('/schools/:id/sms/credit', (req, res) => {
  const schoolId = req.params.id;
  const { units } = req.body; // e.g. 100 units

  const sql = `UPDATE schools SET sms_balance = sms_balance + ? WHERE id = ?`;
  db.query(sql, [units, schoolId], (err, result) => {
    if (err) {
      console.error('Error crediting SMS:', err);
      return res.status(500).json({ error: 'Database error' });
    }
    res.json({ success: true, message: `Credited ${units} SMS units` });
  });
});

// GET sms balance for a school
app.get('/schools/:id/sms-balance', (req, res) => {
  const schoolId = req.params.id;
  db.query('SELECT sms_balance FROM schools WHERE id=?', [schoolId], (err, rows) => {
    if (err) return res.status(500).json({ error: 'DB error' });
    if (!rows.length) return res.status(404).json({ error: 'School not found' });
    res.json({ balance: rows[0].sms_balance });
  });
});

// POST /schools/:id/payment
app.post('/schools/:id/payment', (req, res) => {
  const schoolId = req.params.id;
  const { reference, type } = req.body;

  if (!reference || !type) return res.status(400).json({ success:false, message:"Missing data" });

  if (type === 'sms') {
    // credit SMS balance
    db.query("UPDATE schools SET sms_balance = sms_balance + 100 WHERE id=?", [schoolId], (err) => {
      if (err) return res.status(500).json({ success:false, message:"DB error" });
      return res.json({ success:true, message:"SMS units credited" });
    });
  } else {
    // renew subscription (e.g. 30 days)
    db.query("UPDATE schools SET subscription_status='ACTIVE', subscription_expiry = DATE_ADD(NOW(), INTERVAL 30 DAY) WHERE id=?", [schoolId], (err) => {
      if (err) return res.status(500).json({ success:false, message:"DB error" });
      return res.json({ success:true, message:"Subscription renewed" });
    });
  }
});

app.get('/students', (req, res) => {
  const { schoolId, class: className } = req.query;

  if (!schoolId) {
    return res.status(400).json({ error: 'schoolId is required' });
  }

  let sql = 'SELECT * FROM students WHERE school_id = ?';
  let params = [schoolId];

  if (className) {
    sql += ' AND class = ?';
    params.push(className);
  }

  db.query(sql, params, (err, results) => {
    if (err) {
      console.error("Error fetching students:", err);
      return res.status(500).json({ error: 'Database error' });
    }
    res.json(results);
  });
});


app.get('/classes', (req, res) => {
  const schoolId = req.query.schoolId;
  if (!schoolId) return res.status(400).json({ error: 'schoolId is required' });

  const sql = 'SELECT DISTINCT class FROM students WHERE school_id = ? AND class IS NOT NULL AND class <> ""';
  db.query(sql, [schoolId], (err, results) => {
    if (err) {
      console.error('Error fetching classes', err);
      return res.status(500).json({ error: 'Database error' });
    }
    const classes = results.map(r => r.class);
    res.json(classes);
  });
});

app.delete('/students/:id', (req, res) => {
  const id = req.params.id;
  const sql = 'DELETE FROM students WHERE id = ?';
  db.query(sql, [id], (err, result) => {
    if (err) return res.status(500).json({ error: 'DB error' });
    if (result.affectedRows === 0) return res.status(404).json({ error: 'Not found' });
    res.json({ success: true });
  });
});



// GET single student by ID
app.get('/students/:id', (req, res) => {
    const sql = 'SELECT * FROM students WHERE id = ?';
    db.query(sql, [req.params.id], (err, results) => {
        if (err) {
            console.error('Error fetching student:', err);
            return res.status(500).json({ error: 'Database error' });
        }
        if (results.length === 0) {
            return res.status(404).json({ error: 'Student not found' });
        }
        res.json(results[0]);
    });
});

// ===== SCHOOL FEES & PAYMENTS =====

// Set or update school fee for a term/year
app.post('/schools/:id/set-fee', (req, res) => {
  const schoolId = req.params.id;
  const { year, term, amount } = req.body;

  if (!year || !term || !amount) {
    return res.status(400).json({ error: "year, term, and amount are required" });
  }

  const sql = `
    INSERT INTO school_fees (school_id, year, term, amount)
    VALUES (?, ?, ?, ?)
    ON DUPLICATE KEY UPDATE amount = VALUES(amount)
  `;
  db.query(sql, [schoolId, year, term, amount], (err, result) => {
    if (err) {
      console.error("Error setting fee:", err);
      return res.status(500).json({ error: "Database error" });
    }
    res.json({ success: true, message: "Fee set successfully" });
  });
});

// Record a student payment
app.post('/students/:id/payments', (req, res) => {
  const studentId = req.params.id;
  const { school_id, year, term, amount_paid } = req.body;

  if (!school_id || !year || !term || !amount_paid) {
    return res.status(400).json({ error: "school_id, year, term, and amount_paid required" });
  }

  const sql = `
    INSERT INTO student_payments (student_id, school_id, year, term, amount_paid)
    VALUES (?, ?, ?, ?, ?)
  `;
  db.query(sql, [studentId, school_id, year, term, amount_paid], (err, result) => {
    if (err) {
      console.error("Error recording payment:", err);
      return res.status(500).json({ error: "Database error" });
    }
    res.status(201).json({ success: true, message: "Payment recorded" });
  });
});

// Get a student's payment summary
app.get('/students/:id/payments', (req, res) => {
  const studentId = req.params.id;

  const sql = `
    SELECT sp.year, sp.term, sf.amount AS fee_amount,
           SUM(sp.amount_paid) AS total_paid
    FROM student_payments sp
    LEFT JOIN school_fees sf 
      ON sp.school_id = sf.school_id 
      AND sp.year = sf.year 
      AND sp.term = sf.term
    WHERE sp.student_id = ?
    GROUP BY sp.year, sp.term, sf.amount
    ORDER BY sp.year DESC, FIELD(sp.term, 'First','Second','Third')
  `;

  db.query(sql, [studentId], (err, rows) => {
    if (err) {
      console.error("Error fetching payments:", err);
      return res.status(500).json({ error: "Database error" });
    }
    res.json(rows || []);
  });
});

// Record payment by student full name (per school)
app.post('/schools/:schoolId/student-payments', (req, res) => {
  const schoolId = req.params.schoolId;
  const { student_name, year, term, amount_paid } = req.body;

  if (!student_name || !year || !term || !amount_paid) {
    return res.status(400).json({ error: "student_name, year, term, and amount_paid required" });
  }

  // Find student ID
  const findSql = "SELECT id FROM students WHERE school_id = ? AND name = ? LIMIT 1";
  db.query(findSql, [schoolId, student_name], (err, rows) => {
    if (err) {
      console.error("Error finding student:", err);
      return res.status(500).json({ error: "Database error" });
    }
    if (!rows || rows.length === 0) {
      return res.status(404).json({ error: "Student not found" });
    }

    const studentId = rows[0].id;

    const insertSql = `
      INSERT INTO student_payments (student_id, school_id, year, term, amount_paid)
      VALUES (?, ?, ?, ?, ?)
    `;
    db.query(insertSql, [studentId, schoolId, year, term, amount_paid], (err2, result) => {
      if (err2) {
        console.error("Error inserting payment:", err2);
        return res.status(500).json({ error: "Database error" });
      }
      res.status(201).json({ success: true, message: "Payment recorded", paymentId: result.insertId });
    });
  });
});

// Get all payments for a school (with student names)
app.get('/schools/:id/payments', (req, res) => {
  const schoolId = req.params.id;

  const sql = `
    SELECT sp.id, st.name AS student_name, sp.year, sp.term, sp.amount_paid, sp.payment_date
    FROM student_payments sp
    JOIN students st ON sp.student_id = st.id
    WHERE sp.school_id = ?
    ORDER BY sp.year DESC, FIELD(sp.term,'First','Second','Third'), sp.payment_date DESC
  `;

  db.query(sql, [schoolId], (err, rows) => {
    if (err) {
      console.error("Error fetching school payments:", err);
      return res.status(500).json({ error: "Database error" });
    }
    res.json(rows || []);
  });
});

// Get current fee for a school (latest year + term)
app.get('/schools/:id/current-fee', (req, res) => {
  const schoolId = req.params.id;

  const sql = `
    SELECT year, term, amount 
    FROM school_fees 
    WHERE school_id = ? 
    ORDER BY year DESC, FIELD(term,'First','Second','Third') DESC 
    LIMIT 1
  `;
  db.query(sql, [schoolId], (err, rows) => {
    if (err) {
      console.error("Error fetching fee:", err);
      return res.status(500).json({ error: "Database error" });
    }
    if (!rows.length) {
      return res.json({ message: "No fee set yet" });
    }
    res.json(rows[0]);
  });
});

// Verify Paystack payment
app.post("/verify-payment", async (req, res) => {
  const { reference, studentId, schoolId, term } = req.body;

  try {
    const response = await axios.get(`https://api.paystack.co/transaction/verify/${reference}`, {
      headers: { Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}` }
    });

    const verification = response.data;
    if (verification.data.status === "success") {
      const amountPaid = verification.data.amount / 100; // convert back from kobo
      const year = new Date().getFullYear();

      const sql = `
        INSERT INTO student_payments (student_id, school_id, year, term, amount_paid, payment_date)
        VALUES (?, ?, ?, ?, ?, NOW())
      `;
      db.query(sql, [studentId, schoolId, year, term, amountPaid], (err) => {
        if (err) {
          console.error("DB insert error:", err);
          return res.status(500).json({ success: false, error: "Database error" });
        }
        return res.json({ success: true, message: "Payment recorded." });
      });
    } else {
      res.json({ success: false, message: "Payment verification failed" });
    }
  } catch (err) {
    console.error("Verification error:", err);
    res.status(500).json({ success: false, error: "Verification error" });
  }
});

// ====== ADMIN SUBSCRIPTION ROUTES ======

// Get all schools with computed status
app.get('/admin/schools', requireAdmin, (req, res) => {
  const sql = 'SELECT id, name, email, is_active, subscription_start, subscription_end, created_at FROM schools ORDER BY id DESC';
  db.query(sql, (err, rows) => {
    if (err) return res.status(500).json({ error: 'DB error' });
    const data = rows.map(r => ({ ...r, status: computeStatus(r) }));
    res.json(data);
  });
});

// Activate subscription for N days (default 30)
app.patch('/admin/schools/:id/activate', requireAdmin, (req, res) => {
  const id = req.params.id;
  const days = Number(req.body?.days || 30);
  const start = todaySqlDate();
  const end = addDaysSql(start, days);
  const sql = 'UPDATE schools SET is_active = 1, subscription_start = ?, subscription_end = ? WHERE id = ?';
  db.query(sql, [start, end, id], (err, result) => {
    if (err) return res.status(500).json({ error: 'DB error' });
    if (result.affectedRows === 0) return res.status(404).json({ error: 'School not found' });
    res.json({ success: true, subscription_start: start, subscription_end: end });
  });
});

// Deactivate immediately
app.patch('/admin/schools/:id/deactivate', requireAdmin, (req, res) => {
  const id = req.params.id;
  const sql = 'UPDATE schools SET is_active = 0 WHERE id = ?';
  db.query(sql, [id], (err, result) => {
    if (err) return res.status(500).json({ error: 'DB error' });
    if (result.affectedRows === 0) return res.status(404).json({ error: 'School not found' });
    res.json({ success: true });
  });
});

// Set custom subscription window (explicit dates)
app.patch('/admin/schools/:id/set-subscription', requireAdmin, (req, res) => {
  const id = req.params.id;
  const { start, end, active } = req.body || {};
  const isActive = typeof active === 'boolean' ? (active ? 1 : 0) : 1;
  const sql = 'UPDATE schools SET subscription_start = ?, subscription_end = ?, is_active = ? WHERE id = ?';
  db.query(sql, [start || null, end || null, isActive, id], (err, result) => {
    if (err) return res.status(500).json({ error: 'DB error' });
    if (result.affectedRows === 0) return res.status(404).json({ error: 'School not found' });
    res.json({ success: true });
  });
});

// ====== ADMIN: RESET SCHOOL PASSWORD ======
app.patch('/admin/schools/:id/reset-password', requireAdmin, (req, res) => {
  const id = req.params.id;
  const { newPassword } = req.body;

  if (!newPassword) {
    return res.status(400).json({ error: 'New password required' });
  }

  bcrypt.hash(newPassword, 10, (err, hashed) => {
    if (err) return res.status(500).json({ error: 'Server error' });

    const sql = 'UPDATE schools SET password = ? WHERE id = ?';
    db.query(sql, [hashed, id], (dbErr, result) => {
      if (dbErr) return res.status(500).json({ error: 'Database error' });
      if (result.affectedRows === 0) return res.status(404).json({ error: 'School not found' });

      res.json({ success: true, message: 'Password reset successfully' });
    });
  });
});

// --- CREATE STUDENT ---
app.post('/students', upload.single('passport'), (req, res) => {
  const {
    school_id,
    name,
    gender,
    class: studentClass,
    dob,
    guardian_contact,
    address,
    email,
    parents_phone,
    subjects,
    fee_status,
    admission_date,
    study_period
  } = req.body;

  const passport_url = req.file ? `/uploads/passports/${req.file.filename}` : null;

  if (!school_id || !name) {
    return res.status(400).json({ error: 'school_id and name are required' });
  }

  const sql = `
    INSERT INTO students
    (school_id, name, gender, class, dob, guardian_contact, address, email, parents_phone, subjects, fee_status, admission_date, study_period, passport_url)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `;
  const params = [
    school_id, name, gender || null, studentClass || null, dob || null,
    guardian_contact || null, address || null, email || null, parents_phone || null,
    subjects || null, fee_status || null, admission_date || null, study_period || null,
    passport_url
  ];

  db.query(sql, params, (err, result) => {
    if (err) {
      console.error("Error inserting student:", err);
      return res.status(500).json({ error: 'Database error' });
    }
    res.status(201).json({ message: 'Student created', student_db_id: result.insertId });
  });
});


// Update student (PATCH/PUT)
app.put('/update-student/:id', upload.single('passport'), (req, res) => {
  const studentId = req.params.id;
  // NOTE: req.body fields may be strings; empty strings mean "not provided" if you used appendIfFilled on the client.
  const {
    name,
    gender,
    class: studentClass,
    dob,
    guardian_contact,
    address,
    email,
    parents_phone,
    subjects,
    fee_status,
    student_number // NEW optional field
  } = req.body || {};

  // Build dynamic UPDATE — only include fields that were provided (non-empty/non-undefined)
  const updates = [];
  const values = [];

  if (typeof name !== 'undefined' && name !== '') { updates.push('name = ?'); values.push(name); }
  if (typeof student_number !== 'undefined' && student_number !== '') { updates.push('student_number = ?'); values.push(student_number); }
  if (typeof gender !== 'undefined' && gender !== '') { updates.push('gender = ?'); values.push(gender); }
  if (typeof studentClass !== 'undefined' && studentClass !== '') { updates.push('class = ?'); values.push(studentClass); }
  if (typeof dob !== 'undefined' && dob !== '') { updates.push('dob = ?'); values.push(dob); }
  if (typeof guardian_contact !== 'undefined' && guardian_contact !== '') { updates.push('guardian_contact = ?'); values.push(guardian_contact); }
  if (typeof address !== 'undefined' && address !== '') { updates.push('address = ?'); values.push(address); }
  if (typeof email !== 'undefined' && email !== '') { updates.push('email = ?'); values.push(email); }
  if (typeof parents_phone !== 'undefined' && parents_phone !== '') { updates.push('parents_phone = ?'); values.push(parents_phone); }
  if (typeof subjects !== 'undefined' && subjects !== '') { updates.push('subjects = ?'); values.push(subjects); }
  if (typeof fee_status !== 'undefined' && fee_status !== '') { updates.push('fee_status = ?'); values.push(fee_status); }

  // handle passport file if uploaded
  if (req.file) {
    updates.push('passport_url = ?');
    values.push(`/uploads/passports/${req.file.filename}`);
  }

  if (updates.length === 0) {
    return res.status(400).json({ error: 'No fields provided to update' });
  }

  const sql = `UPDATE students SET ${updates.join(', ')} WHERE id = ?`;
  values.push(studentId);

  db.query(sql, values, (err, result) => {
    if (err) {
      console.error('Error updating student:', err);
      return res.status(500).json({ error: 'Database error' });
    }

    // Optionally return the updated student row so frontend can refresh state
    db.query('SELECT * FROM students WHERE id = ?', [studentId], (err2, rows2) => {
      if (err2) {
        console.error('Error fetching updated student:', err2);
        return res.json({ message: 'Student updated' });
      }
      res.json({ message: 'Student updated', student: rows2[0] });
    });
  });
});



// Get single student
app.get('/students/:id', (req, res) => {
    const { id } = req.params;
    db.query('SELECT * FROM students WHERE id = ?', [id], (err, results) => {
        if (err) return res.status(500).json({ error: 'Database error' });
        if (results.length === 0) return res.status(404).json({ error: 'Student not found' });
        res.json(results[0]);
    });
});

// Student login with name + dob
app.post("/student-login", (req, res) => {
  const { name, dob } = req.body;
  if (!name || !dob) {
    return res.status(400).json({ message: "Name and date of birth required" });
  }

  const sql = "SELECT * FROM students WHERE name = ? AND dob = ? LIMIT 1";
  db.query(sql, [name, dob], (err, results) => {
    if (err) {
      console.error("Error during student login:", err);
      return res.status(500).json({ message: "Database error" });
    }
    if (!results || results.length === 0) {
      return res.status(401).json({ message: "Invalid name or date of birth" });
    }
    res.json({ success: true, student: results[0] });
  });
});


// ====== STATIC (OPTIONAL) ======
// app.use(express.static(path.join(__dirname, 'public')));

app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});