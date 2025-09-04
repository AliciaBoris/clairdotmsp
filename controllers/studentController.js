const db = require('../config/db');

// create student
exports.createStudent = (req, res) => {
  const school_id = req.school && req.school.school_id;
  if (!school_id) return res.status(401).json({ error: 'Unauthorized' });

  const {
    name,
    class_name,
    gender,
    address,
    parent_guardian,
    phone,
    fee_status = 'unpaid',
    fee_balance = 0.00
  } = req.body;

  if (!name) return res.status(400).json({ error: 'Student name is required' });

  const sql = `INSERT INTO students
    (school_id, name, class, gender, address, parent_guardian, phone, fee_status, fee_balance)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`;

  db.query(sql, [
    school_id,
    name,
    class_name || null,
    gender || 'Other',
    address || null,
    parent_guardian || null,
    phone || null,
    fee_status,
    fee_balance
  ], (err, result) => {
    if (err) {
      console.error('createStudent error:', err);
      return res.status(500).json({ error: 'Failed to create student' });
    }
    res.json({ message: 'Student created', studentId: result.insertId });
  });
};

// get all students for the authenticated school
exports.getStudents = (req, res) => {
  const school_id = req.school && req.school.school_id;
  if (!school_id) return res.status(401).json({ error: 'Unauthorized' });

  db.query('SELECT * FROM students WHERE school_id = ?', [school_id], (err, results) => {
    if (err) {
      console.error('getStudents error:', err);
      return res.status(500).json({ error: 'Failed to fetch students' });
    }
    res.json(results);
  });
};

// get single student
exports.getStudent = (req, res) => {
  const school_id = req.school && req.school.school_id;
  const studentId = req.params.id;
  if (!school_id) return res.status(401).json({ error: 'Unauthorized' });

  db.query('SELECT * FROM students WHERE id = ? AND school_id = ?', [studentId, school_id], (err, results) => {
    if (err) return res.status(500).json({ error: 'Failed to fetch student' });
    if (results.length === 0) return res.status(404).json({ error: 'Student not found' });
    res.json(results[0]);
  });
};

// update student
exports.updateStudent = (req, res) => {
  const school_id = req.school && req.school.school_id;
  const studentId = req.params.id;
  if (!school_id) return res.status(401).json({ error: 'Unauthorized' });

  const fields = [];
  const values = [];

  // allowed update fields
  const allowed = ['name','class_name','gender','address','parent_guardian','phone','fee_status','fee_balance'];
  allowed.forEach(key => {
    if (req.body[key] !== undefined) {
      if (key === 'class_name') {
        fields.push('class = ?');
        values.push(req.body[key]);
      } else {
        fields.push(`${key === 'class_name' ? 'class' : key} = ?`);
        values.push(req.body[key]);
      }
    }
  });

  if (fields.length === 0) return res.status(400).json({ error: 'No fields to update' });

  values.push(studentId, school_id);

  const sql = `UPDATE students SET ${fields.join(', ')} WHERE id = ? AND school_id = ?`;
  db.query(sql, values, (err, result) => {
    if (err) {
      console.error('updateStudent error:', err);
      return res.status(500).json({ error: 'Failed to update student' });
    }
    res.json({ message: 'Student updated' });
  });
};

// delete student
exports.deleteStudent = (req, res) => {
  const school_id = req.school && req.school.school_id;
  const studentId = req.params.id;
  if (!school_id) return res.status(401).json({ error: 'Unauthorized' });

  db.query('DELETE FROM students WHERE id = ? AND school_id = ?', [studentId, school_id], (err, result) => {
    if (err) {
      console.error('deleteStudent error:', err);
      return res.status(500).json({ error: 'Failed to delete student' });
    }
    res.json({ message: 'Student deleted' });
  });
};
