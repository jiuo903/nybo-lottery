const express = require('express');
const cors = require('cors');
const { MongoClient } = require('mongodb');
const path = require('path');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static('public'));  // 提供前端静态文件

// ==================== MongoDB 配置 ====================
// ⚠️ 请替换为您的 MongoDB 连接字符串
// 获取方式：https://cloud.mongodb.com 注册免费账号 → 创建集群 → 获取连接字符串
const MONGODB_URI = 'mongodb+srv://nybo_user:nybo_2024@cluster0.htt8doi.mongodb.net/nybo?appName=Cluster0';

let db;
let teamsCollection;
let lotteryCollection;
let configCollection;
let presetCollection;

// 连接 MongoDB
async function connectDB() {
    try {
        const client = new MongoClient(MONGODB_URI);
        await client.connect();
        db = client.db('nybo');
        teamsCollection = db.collection('teams');
        lotteryCollection = db.collection('lottery_results');
        configCollection = db.collection('group_configs');
        presetCollection = db.collection('presets');
        
        // 创建索引
        await teamsCollection.createIndex({ teamId: 1 }, { unique: true });
        await lotteryCollection.createIndex({ teamId: 1 }, { unique: true });
        await presetCollection.createIndex({ teamId: 1 }, { unique: true });
        await configCollection.createIndex({ ageGroup: 1 }, { unique: true });
        
        console.log('✅ MongoDB 连接成功');
        return true;
    } catch (err) {
        console.error('❌ MongoDB 连接失败:', err.message);
        console.log('⚠️ 请检查 MONGODB_URI 是否正确');
        return false;
    }
}

// ==================== 队伍管理 API ====================

// 获取所有队伍
app.get('/api/teams', async (req, res) => {
    try {
        const teams = await teamsCollection.find().sort({ ageGroup: 1, teamId: 1 }).toArray();
        res.json(teams);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 批量导入队伍
app.post('/api/teams/batch', async (req, res) => {
    try {
        const { teams } = req.body;
        let successCount = 0;
        
        for (const team of teams) {
            const result = await teamsCollection.updateOne(
                { teamId: team.teamId },
                { $set: { ...team, createTime: new Date() } },
                { upsert: true }
            );
            if (result.upsertedCount > 0 || result.modifiedCount > 0) successCount++;
        }
        
        res.json({ success: true, count: successCount });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 清空所有队伍
app.delete('/api/teams', async (req, res) => {
    try {
        await teamsCollection.deleteMany({});
        await lotteryCollection.deleteMany({});
        await presetCollection.deleteMany({});
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 登录验证
app.post('/api/teams/login', async (req, res) => {
    try {
        const { ageGroup, coachName, coachPhone, teamName } = req.body;
        const team = await teamsCollection.findOne({ 
            ageGroup, 
            coachName, 
            coachPhone, 
            name: teamName 
        });
        
        if (team) {
            res.json({ success: true, team });
        } else {
            res.json({ success: false, message: '验证失败，请核对信息' });
        }
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==================== 抽签 API ====================

// 获取所有抽签结果
app.get('/api/lottery', async (req, res) => {
    try {
        const results = await lotteryCollection.find().toArray();
        res.json(results);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 获取单个队伍的抽签结果
app.get('/api/lottery/team/:teamId', async (req, res) => {
    try {
        const result = await lotteryCollection.findOne({ teamId: req.params.teamId });
        res.json({ success: !!result, result });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 执行抽签
app.post('/api/lottery/draw', async (req, res) => {
    try {
        const { teamId, ageGroup } = req.body;
        
        // 检查是否已抽签
        const existing = await lotteryCollection.findOne({ teamId });
        if (existing) {
            return res.json({ success: true, result: existing });
        }
        
        // 检查队伍是否存在
        const team = await teamsCollection.findOne({ teamId });
        if (!team) {
            return res.status(400).json({ success: false, message: '队伍不存在' });
        }
        
        // 检查预设
        const preset = await presetCollection.findOne({ teamId });
        if (preset) {
            const result = {
                teamId,
                groupLetter: preset.groupLetter,
                position: preset.position,
                autoAssigned: false,
                drawTime: new Date()
            };
            await lotteryCollection.insertOne(result);
            return res.json({ success: true, result });
        }
        
        // 获取分组配置
        const config = await configCollection.findOne({ ageGroup });
        if (!config) {
            return res.status(400).json({ success: false, message: '未配置分组，请联系管理员' });
        }
        
        const groupLetters = JSON.parse(config.groupLetters);
        const slotsPerGroup = JSON.parse(config.slotsPerGroup);
        
        // 获取已抽签队伍
        const drawn = await lotteryCollection.find().toArray();
        const groupCount = {};
        for (const r of drawn) {
            groupCount[r.groupLetter] = (groupCount[r.groupLetter] || 0) + 1;
        }
        
        // 找出可用小组
        const availableGroups = [];
        for (let i = 0; i < groupLetters.length; i++) {
            const letter = groupLetters[i];
            const count = groupCount[letter] || 0;
            if (count < slotsPerGroup[i]) {
                availableGroups.push(letter);
            }
        }
        
        if (availableGroups.length === 0) {
            return res.status(400).json({ success: false, message: '所有小组已满' });
        }
        
        // 随机选择小组
        const randomGroup = availableGroups[Math.floor(Math.random() * availableGroups.length)];
        const position = (groupCount[randomGroup] || 0) + 1;
        
        const result = {
            teamId,
            groupLetter: randomGroup,
            position,
            autoAssigned: false,
            drawTime: new Date()
        };
        await lotteryCollection.insertOne(result);
        res.json({ success: true, result });
        
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// 重置所有抽签
app.delete('/api/lottery', async (req, res) => {
    try {
        await lotteryCollection.deleteMany({});
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==================== 配置 API ====================

// 获取所有分组配置
app.get('/api/config/groups', async (req, res) => {
    try {
        const configs = await configCollection.find().toArray();
        res.json(configs);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 保存分组配置
app.post('/api/config/groups', async (req, res) => {
    try {
        const { ageGroup, groupLetters, slotsPerGroup, numGroups } = req.body;
        await configCollection.updateOne(
            { ageGroup },
            { 
                $set: { 
                    groupLetters: JSON.stringify(groupLetters), 
                    slotsPerGroup: JSON.stringify(slotsPerGroup), 
                    numGroups,
                    updateTime: new Date()
                } 
            },
            { upsert: true }
        );
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 获取所有预设
app.get('/api/config/presets', async (req, res) => {
    try {
        const presets = await presetCollection.find().toArray();
        res.json(presets);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 保存预设
app.post('/api/config/presets', async (req, res) => {
    try {
        const { teamId, groupLetter, position } = req.body;
        await presetCollection.updateOne(
            { teamId },
            { $set: { groupLetter, position, updateTime: new Date() } },
            { upsert: true }
        );
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 清除所有预设
app.delete('/api/config/presets', async (req, res) => {
    try {
        await presetCollection.deleteMany({});
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==================== 备份 API ====================

// 导出备份
app.get('/api/backup', async (req, res) => {
    try {
        const backup = {
            version: '1.0',
            exportTime: new Date().toISOString(),
            teams: await teamsCollection.find().toArray(),
            lottery: await lotteryCollection.find().toArray(),
            presets: await presetCollection.find().toArray(),
            groupConfigs: await configCollection.find().toArray()
        };
        res.json(backup);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 导入备份
app.post('/api/backup', async (req, res) => {
    try {
        const { teams, lottery, presets, groupConfigs } = req.body;
        
        if (teams && teams.length > 0) {
            for (const team of teams) {
                await teamsCollection.updateOne(
                    { teamId: team.teamId },
                    { $set: team },
                    { upsert: true }
                );
            }
        }
        
        if (lottery && lottery.length > 0) {
            for (const item of lottery) {
                await lotteryCollection.updateOne(
                    { teamId: item.teamId },
                    { $set: item },
                    { upsert: true }
                );
            }
        }
        
        if (presets && presets.length > 0) {
            for (const preset of presets) {
                await presetCollection.updateOne(
                    { teamId: preset.teamId },
                    { $set: preset },
                    { upsert: true }
                );
            }
        }
        
        if (groupConfigs && groupConfigs.length > 0) {
            for (const config of groupConfigs) {
                await configCollection.updateOne(
                    { ageGroup: config.ageGroup },
                    { $set: config },
                    { upsert: true }
                );
            }
        }
        
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==================== 统计 API ====================
app.get('/api/stats', async (req, res) => {
    try {
        const totalTeams = await teamsCollection.countDocuments();
        const drawnTeams = await lotteryCollection.countDocuments();
        res.json({ totalTeams, drawnTeams });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==================== 健康检查 ====================
app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// ==================== 启动服务器 ====================
const PORT = process.env.PORT || 3001;

connectDB().then((connected) => {
    if (connected) {
        app.listen(PORT, () => {
            console.log('');
            console.log('========================================');
            console.log('  🏀 NYBO Lottery Server Started!');
            console.log('========================================');
            console.log(`  📡 API地址: http://localhost:${PORT}/api`);
            console.log(`  🌐 前端页面: http://localhost:${PORT}`);
            console.log(`  💾 数据库: MongoDB Atlas (云端)`);
            console.log('========================================');
            console.log('');
        });
    } else {
        console.log('');
        console.log('========================================');
        console.log('  ❌ 服务器启动失败');
        console.log('========================================');
        console.log('  请检查 MongoDB 连接字符串是否正确');
        console.log('  获取免费数据库: https://cloud.mongodb.com');
        console.log('========================================');
        console.log('');
    }
});