const mysql2 = require('mysql2');

const db = mysql2.createConnection({
  host: 'localhost',  
  user: 'root',   
  password: '#85CHigozie',  
  database: 'multi_school_db' 
});

db.connect((err) => {
  if (err) {
    console.error('Database connection failed:', err.message);
    process.exit(1); 
  }
  console.log('Connected to MySQL database.');
});

module.exports = db;
