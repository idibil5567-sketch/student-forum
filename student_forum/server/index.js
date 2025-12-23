import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import Database from 'better-sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3002;
const JWT_SECRET = process.env.JWT_SECRET || 'your-secret-key-change-in-production';

// Database setup
const db = new Database(path.join(__dirname, 'forum.db'));

// Initialize database tables
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT UNIQUE NOT NULL,
    password TEXT NOT NULL,
    name TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS topics (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT,
    author_id INTEGER NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (author_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    content TEXT NOT NULL,
    topic_id INTEGER NOT NULL,
    author_id INTEGER NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (topic_id) REFERENCES topics(id),
    FOREIGN KEY (author_id) REFERENCES users(id)
  );
`);

// Middleware
app.use(cors({
  origin: process.env.CLIENT_URL || 'http://localhost:5173',
  credentials: true
}));
app.use(express.json());
app.use(cookieParser());

// Auth middleware
const authMiddleware = (req, res, next) => {
  const token = req.cookies.token || req.headers.authorization?.split(' ')[1];
  
  if (!token) {
    return res.status(401).json({ error: 'Требуется авторизация' });
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;
    next();
  } catch (error) {
    return res.status(401).json({ error: 'Недействительный токен' });
  }
};

// Optional auth middleware (doesn't fail if no token)
const optionalAuth = (req, res, next) => {
  const token = req.cookies.token || req.headers.authorization?.split(' ')[1];
  
  if (token) {
    try {
      const decoded = jwt.verify(token, JWT_SECRET);
      req.user = decoded;
    } catch (error) {
      // Token invalid, but continue without user
    }
  }
  next();
};

// ==================== AUTH ROUTES ====================

// Register
app.post('/api/auth/register', async (req, res) => {
  try {
    const { email, password, name } = req.body;

    if (!email || !password || !name) {
      return res.status(400).json({ error: 'Все поля обязательны' });
    }

    if (password.length < 6) {
      return res.status(400).json({ error: 'Пароль должен быть не менее 6 символов' });
    }

    // Check if user exists
    const existingUser = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (existingUser) {
      return res.status(400).json({ error: 'Пользователь с таким email уже существует' });
    }

    // Hash password
    const hashedPassword = await bcrypt.hash(password, 10);

    // Create user
    const result = db.prepare('INSERT INTO users (email, password, name) VALUES (?, ?, ?)').run(email, hashedPassword, name);

    // Generate token
    const token = jwt.sign({ id: result.lastInsertRowid, email, name }, JWT_SECRET, { expiresIn: '7d' });

    res.cookie('token', token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: 7 * 24 * 60 * 60 * 1000 // 7 days
    });

    res.json({ user: { id: result.lastInsertRowid, email, name } });
  } catch (error) {
    console.error('Register error:', error);
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

// Login
app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({ error: 'Email и пароль обязательны' });
    }

    // Find user
    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
    if (!user) {
      return res.status(401).json({ error: 'Неверный email или пароль' });
    }

    // Check password
    const validPassword = await bcrypt.compare(password, user.password);
    if (!validPassword) {
      return res.status(401).json({ error: 'Неверный email или пароль' });
    }

    // Generate token
    const token = jwt.sign({ id: user.id, email: user.email, name: user.name }, JWT_SECRET, { expiresIn: '7d' });

    res.cookie('token', token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: 7 * 24 * 60 * 60 * 1000
    });

    res.json({ user: { id: user.id, email: user.email, name: user.name } });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

// Logout
app.post('/api/auth/logout', (req, res) => {
  res.clearCookie('token');
  res.json({ success: true });
});

// Get current user
app.get('/api/auth/me', optionalAuth, (req, res) => {
  if (req.user) {
    res.json({ user: req.user });
  } else {
    res.json({ user: null });
  }
});

// ==================== TOPICS ROUTES ====================

// Get all topics
app.get('/api/topics', (req, res) => {
  try {
    const topics = db.prepare(`
      SELECT 
        t.id, t.title, t.description, t.created_at, t.updated_at,
        u.id as author_id, u.name as author_name,
        (SELECT COUNT(*) FROM messages WHERE topic_id = t.id) as message_count
      FROM topics t
      JOIN users u ON t.author_id = u.id
      ORDER BY t.created_at DESC
    `).all();

    res.json(topics);
  } catch (error) {
    console.error('Get topics error:', error);
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

// Get single topic with messages
app.get('/api/topics/:id', (req, res) => {
  try {
    const { id } = req.params;

    const topic = db.prepare(`
      SELECT 
        t.id, t.title, t.description, t.created_at, t.updated_at,
        u.id as author_id, u.name as author_name
      FROM topics t
      JOIN users u ON t.author_id = u.id
      WHERE t.id = ?
    `).get(id);

    if (!topic) {
      return res.status(404).json({ error: 'Тема не найдена' });
    }

    const messages = db.prepare(`
      SELECT 
        m.id, m.content, m.created_at, m.updated_at,
        u.id as author_id, u.name as author_name
      FROM messages m
      JOIN users u ON m.author_id = u.id
      WHERE m.topic_id = ?
      ORDER BY m.created_at ASC
    `).all(id);

    res.json({ ...topic, messages });
  } catch (error) {
    console.error('Get topic error:', error);
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

// Create topic
app.post('/api/topics', authMiddleware, (req, res) => {
  try {
    const { title, description } = req.body;

    if (!title || title.trim().length === 0) {
      return res.status(400).json({ error: 'Название темы обязательно' });
    }

    const result = db.prepare('INSERT INTO topics (title, description, author_id) VALUES (?, ?, ?)').run(title.trim(), description?.trim() || null, req.user.id);

    const topic = db.prepare(`
      SELECT 
        t.id, t.title, t.description, t.created_at, t.updated_at,
        u.id as author_id, u.name as author_name
      FROM topics t
      JOIN users u ON t.author_id = u.id
      WHERE t.id = ?
    `).get(result.lastInsertRowid);

    res.status(201).json(topic);
  } catch (error) {
    console.error('Create topic error:', error);
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

// ==================== MESSAGES ROUTES ====================

// Create message
app.post('/api/messages', authMiddleware, (req, res) => {
  try {
    const { content, topicId } = req.body;

    if (!content || content.trim().length === 0) {
      return res.status(400).json({ error: 'Сообщение не может быть пустым' });
    }

    // Check if topic exists
    const topic = db.prepare('SELECT id FROM topics WHERE id = ?').get(topicId);
    if (!topic) {
      return res.status(404).json({ error: 'Тема не найдена' });
    }

    const result = db.prepare('INSERT INTO messages (content, topic_id, author_id) VALUES (?, ?, ?)').run(content.trim(), topicId, req.user.id);

    const message = db.prepare(`
      SELECT 
        m.id, m.content, m.created_at, m.updated_at,
        u.id as author_id, u.name as author_name
      FROM messages m
      JOIN users u ON m.author_id = u.id
      WHERE m.id = ?
    `).get(result.lastInsertRowid);

    res.status(201).json(message);
  } catch (error) {
    console.error('Create message error:', error);
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

// Update message
app.put('/api/messages/:id', authMiddleware, (req, res) => {
  try {
    const { id } = req.params;
    const { content } = req.body;

    if (!content || content.trim().length === 0) {
      return res.status(400).json({ error: 'Сообщение не может быть пустым' });
    }

    // Check if message exists and belongs to user
    const message = db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
    if (!message) {
      return res.status(404).json({ error: 'Сообщение не найдено' });
    }

    if (message.author_id !== req.user.id) {
      return res.status(403).json({ error: 'Вы можете редактировать только свои сообщения' });
    }

    db.prepare('UPDATE messages SET content = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(content.trim(), id);

    const updatedMessage = db.prepare(`
      SELECT 
        m.id, m.content, m.created_at, m.updated_at,
        u.id as author_id, u.name as author_name
      FROM messages m
      JOIN users u ON m.author_id = u.id
      WHERE m.id = ?
    `).get(id);

    res.json(updatedMessage);
  } catch (error) {
    console.error('Update message error:', error);
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

// Delete message
app.delete('/api/messages/:id', authMiddleware, (req, res) => {
  try {
    const { id } = req.params;

    // Check if message exists and belongs to user
    const message = db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
    if (!message) {
      return res.status(404).json({ error: 'Сообщение не найдено' });
    }

    if (message.author_id !== req.user.id) {
      return res.status(403).json({ error: 'Вы можете удалять только свои сообщения' });
    }

    db.prepare('DELETE FROM messages WHERE id = ?').run(id);

    res.json({ success: true });
  } catch (error) {
    console.error('Delete message error:', error);
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

// Serve static files in production
if (process.env.NODE_ENV === 'production') {
  app.use(express.static(path.join(__dirname, '../client/dist')));
  app.get('*', (req, res) => {
    res.sendFile(path.join(__dirname, '../client/dist/index.html'));
  });
}

app.listen(PORT, () => {
  console.log(`Сервер запущен на порту ${PORT}`);
});
