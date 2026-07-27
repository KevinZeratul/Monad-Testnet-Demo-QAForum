// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

contract QAForum {
    // 基点分母：2,000 = 20% / Basis points: 2,000 = 20%.
    uint256 private constant BPS_DENOMINATOR = 10_000;
    uint256 private constant MAX_TITLE_BYTES = 120;
    uint256 private constant MAX_CONTENT_BYTES = 2_000;

    // 问题只会从 Open 进入 Sealed 或 Withdrawn，不可逆转。
    // A question moves from Open to Sealed or Withdrawn and cannot be reopened.
    enum QuestionStatus {
        Open,
        Sealed,
        Withdrawn
    }

    // 管理员可修改的全局参数，仅影响修改后创建的新问题。
    // Admin-managed defaults apply only to questions created after the update.
    struct ProtocolConfig {
        uint256 minimumBounty;
        uint256 renewalFee;
        uint256 renewalDuration;
        uint256 reviewFeeBps;
        uint256 minimumAnswerBytes;
    }

    struct Question {
        uint256 id;
        address asker;
        string title;
        string content;
        uint256 bounty;
        uint256 expiresAt;
        uint256 acceptedAnswerId;
        uint256 answerCount;
        bool answersUnlocked;
        QuestionStatus status;
        // 创建时保存参数快照，避免管理员修改规则影响已有问题。
        // Snapshot terms at creation so admin updates cannot change existing questions.
        uint256 renewalFee;
        uint256 renewalDuration;
        uint256 reviewFeeBps;
        uint256 minimumAnswerBytes;
        // 双方都完成非免费报价后才收费；任何一方要求免费则价格为零。
        // Paid access starts only after both quote; either owner can require free access.
        uint256 askerPrice;
        uint256 answererPrice;
        bool askerPriceSet;
        bool answererPriceSet;
        bool askerRequiresFree;
        bool answererRequiresFree;
    }

    struct Answer {
        uint256 id;
        uint256 questionId;
        address author;
        string content;
        uint256 createdAt;
        uint256 updatedAt;
        bool isAccepted;
    }

    struct DiscussionPost {
        uint256 id;
        address author;
        string content;
        uint256 createdAt;
    }

    // 列表页使用的轻量摘要，不返回正文和内部定价状态。
    // Lightweight list item without content or internal pricing state.
    struct QuestionSummary {
        uint256 id;
        address asker;
        string title;
        uint256 bounty;
        uint256 expiresAt;
        uint256 renewalFee;
        uint256 acceptedAnswerId;
        uint256 answerCount;
        QuestionStatus status;
        uint256 accessPrice;
    }

    address public owner;
    ProtocolConfig public protocolConfig;
    uint256 public questionCount;
    uint256 public answerCount;
    uint256 public treasuryBalance;

    mapping(uint256 => Question) private questions;
    mapping(uint256 => Answer) private answers;
    mapping(uint256 => uint256[]) private questionAnswerIds;
    // 一个地址对同一问题只能提交一个正式回答，但采纳前可以编辑。
    // One formal answer per address and question; it remains editable before sealing.
    mapping(uint256 => mapping(address => uint256)) public answerIdByAuthor;
    // 付费权限永久保留；免费浏览不会写入此映射。
    // Purchased access is permanent; free views are not recorded here.
    mapping(uint256 => mapping(address => bool)) public hasPurchasedAccess;
    mapping(uint256 => DiscussionPost[]) private discussionPosts;
    // Pull-payment 余额：用户主动提现，业务函数不直接向外部地址转账。
    // Pull-payment balances: users withdraw instead of receiving funds during business calls.
    mapping(address => uint256) public pendingWithdrawals;

    uint256 private reentrancyLock = 1;

    event ProtocolConfigUpdated(
        uint256 minimumBounty,
        uint256 renewalFee,
        uint256 renewalDuration,
        uint256 reviewFeeBps,
        uint256 minimumAnswerBytes
    );
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event QuestionCreated(uint256 indexed questionId, address indexed asker, uint256 bounty, uint256 expiresAt);
    event QuestionRenewed(uint256 indexed questionId, uint256 fee, uint256 newExpiresAt);
    event QuestionWithdrawn(uint256 indexed questionId, uint256 refundedBounty);
    event AnswerCreated(uint256 indexed answerId, uint256 indexed questionId, address indexed author);
    event AnswerUpdated(uint256 indexed answerId, uint256 indexed questionId);
    event AnswersUnlocked(uint256 indexed questionId, uint256 reviewFee);
    event AnswerAccepted(uint256 indexed questionId, uint256 indexed answerId, address indexed answerer);
    event PriceUpdated(uint256 indexed questionId, address indexed coOwner, uint256 price);
    event FreeAccessUpdated(uint256 indexed questionId, address indexed coOwner, bool requiresFree);
    event AccessPurchased(uint256 indexed questionId, address indexed buyer, uint256 price);
    event DiscussionPostCreated(uint256 indexed questionId, uint256 indexed postId, address indexed author);
    event Withdrawal(address indexed account, uint256 amount);
    event TreasuryWithdrawal(address indexed recipient, uint256 amount);

    error Unauthorized();
    error InvalidConfiguration();
    error InvalidPayment(uint256 expected, uint256 received);
    error EmptyTitle();
    error EmptyContent();
    error TitleTooLong();
    error ContentTooLong();
    error ContentTooShort();
    error QuestionNotFound();
    error AnswerNotFound();
    error QuestionNotOpen();
    error QuestionExpired();
    error QuestionStillActive();
    error AnswersLocked();
    error NoAnswers();
    error AlreadyAnswered();
    error AskerCannotAnswer();
    error AnswerBelongsToAnotherQuestion();
    error AnswerAlreadyAccepted();
    error PriceIsFree();
    error AccessAlreadyGranted();
    error NothingToWithdraw();
    error TransferFailed();

    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized();
        _;
    }

    // 防止外部收款合约在转账回调中重复进入提现函数。
    // Blocks a receiving contract from re-entering withdrawal during its callback.
    modifier nonReentrant() {
        if (reentrancyLock != 1) revert Unauthorized();
        reentrancyLock = 2;
        _;
        reentrancyLock = 1;
    }

    constructor() {
        owner = msg.sender;
        protocolConfig = ProtocolConfig({
            minimumBounty: 0.01 ether,
            renewalFee: 0.001 ether,
            renewalDuration: 7 days,
            reviewFeeBps: 2_000,
            minimumAnswerBytes: 30
        });
        emit OwnershipTransferred(address(0), msg.sender);
    }

    function setProtocolConfig(ProtocolConfig calldata newConfig) external onlyOwner {
        if (
            newConfig.minimumBounty == 0 ||
            newConfig.renewalFee == 0 ||
            newConfig.renewalDuration == 0 ||
            newConfig.reviewFeeBps > BPS_DENOMINATOR ||
            newConfig.minimumAnswerBytes == 0 ||
            newConfig.minimumAnswerBytes > MAX_CONTENT_BYTES
        ) revert InvalidConfiguration();

        protocolConfig = newConfig;
        emit ProtocolConfigUpdated(
            newConfig.minimumBounty,
            newConfig.renewalFee,
            newConfig.renewalDuration,
            newConfig.reviewFeeBps,
            newConfig.minimumAnswerBytes
        );
    }

    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert InvalidConfiguration();
        address previousOwner = owner;
        owner = newOwner;
        emit OwnershipTransferred(previousOwner, newOwner);
    }

    function createQuestion(
        string calldata title,
        string calldata content
    ) external payable returns (uint256 questionId) {
        _validateQuestionText(title, content);

        // msg.value 全部作为可退悬赏，由合约托管。
        // The full msg.value is a refundable bounty held in escrow.
        ProtocolConfig memory config = protocolConfig;
        if (msg.value < config.minimumBounty) {
            revert InvalidPayment(config.minimumBounty, msg.value);
        }

        questionId = ++questionCount;
        uint256 expiresAt = block.timestamp + config.renewalDuration;
        Question storage question = questions[questionId];
        question.id = questionId;
        question.asker = msg.sender;
        question.title = title;
        question.content = content;
        question.bounty = msg.value;
        question.expiresAt = expiresAt;
        question.status = QuestionStatus.Open;
        question.renewalFee = config.renewalFee;
        question.renewalDuration = config.renewalDuration;
        question.reviewFeeBps = config.reviewFeeBps;
        question.minimumAnswerBytes = config.minimumAnswerBytes;

        emit QuestionCreated(questionId, msg.sender, msg.value, expiresAt);
    }

    function renewQuestion(uint256 questionId) external payable {
        Question storage question = _existingQuestion(questionId);
        _requireAsker(question);
        if (question.status != QuestionStatus.Open) revert QuestionNotOpen();
        if (msg.value != question.renewalFee) {
            revert InvalidPayment(question.renewalFee, msg.value);
        }

        // 已过期问题从当前时间续期，未过期问题在剩余时间后继续累加。
        // Expired questions renew from now; active questions extend their remaining time.
        uint256 renewalStart = block.timestamp > question.expiresAt
            ? block.timestamp
            : question.expiresAt;
        question.expiresAt = renewalStart + question.renewalDuration;
        treasuryBalance += msg.value; // 续费不退 / Renewal fees are non-refundable.

        emit QuestionRenewed(questionId, msg.value, question.expiresAt);
    }

    function withdrawQuestion(uint256 questionId) external {
        Question storage question = _existingQuestion(questionId);
        _requireAsker(question);
        if (question.status != QuestionStatus.Open) revert QuestionNotOpen();

        // 撤回永久关闭旧问题，仅退悬赏；续费和查看费留在金库。
        // Withdrawal permanently closes the question and refunds only its bounty.
        question.status = QuestionStatus.Withdrawn;
        pendingWithdrawals[msg.sender] += question.bounty;

        emit QuestionWithdrawn(questionId, question.bounty);
    }

    function addAnswer(
        uint256 questionId,
        string calldata content
    ) external returns (uint256 answerId) {
        Question storage question = _activeQuestion(questionId);
        _validateAnswerText(content, question.minimumAnswerBytes);
        if (msg.sender == question.asker) revert AskerCannotAnswer();
        if (answerIdByAuthor[questionId][msg.sender] != 0) revert AlreadyAnswered();

        answerId = ++answerCount;
        answers[answerId] = Answer({
            id: answerId,
            questionId: questionId,
            author: msg.sender,
            content: content,
            createdAt: block.timestamp,
            updatedAt: block.timestamp,
            isAccepted: false
        });
        answerIdByAuthor[questionId][msg.sender] = answerId;
        questionAnswerIds[questionId].push(answerId);
        question.answerCount++;

        emit AnswerCreated(answerId, questionId, msg.sender);
    }

    function updateAnswer(uint256 answerId, string calldata content) external {
        Answer storage answer = answers[answerId];
        if (answer.id == 0) revert AnswerNotFound();
        if (answer.author != msg.sender) revert Unauthorized();

        Question storage question = _activeQuestion(answer.questionId);
        _validateAnswerText(content, question.minimumAnswerBytes);
        answer.content = content;
        answer.updatedAt = block.timestamp;

        emit AnswerUpdated(answerId, answer.questionId);
    }

    function reviewFee(uint256 questionId) public view returns (uint256) {
        Question storage question = _existingQuestion(questionId);
        return question.bounty * question.reviewFeeBps / BPS_DENOMINATOR;
    }

    function unlockAnswers(uint256 questionId) external payable {
        Question storage question = _activeQuestion(questionId);
        _requireAsker(question);
        if (question.answerCount == 0) revert NoAnswers();
        if (question.answersUnlocked) revert AccessAlreadyGranted();

        // 题主只支付一次悬赏的 20%，解锁该问题现在及后续的全部回答。
        // The asker pays 20% of the bounty once to unlock all current and future answers.
        uint256 fee = reviewFee(questionId);
        if (msg.value != fee) revert InvalidPayment(fee, msg.value);
        question.answersUnlocked = true;
        treasuryBalance += msg.value;

        emit AnswersUnlocked(questionId, msg.value);
    }

    function acceptAnswer(uint256 questionId, uint256 answerId) external {
        Question storage question = _activeQuestion(questionId);
        _requireAsker(question);
        if (!question.answersUnlocked) revert AnswersLocked();
        if (question.acceptedAnswerId != 0) revert AnswerAlreadyAccepted();

        Answer storage answer = answers[answerId];
        if (answer.id == 0) revert AnswerNotFound();
        if (answer.questionId != questionId) revert AnswerBelongsToAnotherQuestion();

        // 采纳后封存，悬赏进入回答者待提现余额。
        // Acceptance seals the question and credits the bounty to the answerer.
        question.acceptedAnswerId = answerId;
        question.status = QuestionStatus.Sealed;
        answer.isAccepted = true;
        pendingWithdrawals[answer.author] += question.bounty;

        emit AnswerAccepted(questionId, answerId, answer.author);
    }

    function setPrice(uint256 questionId, uint256 price) external {
        Question storage question = _sealedQuestionForCoOwner(questionId);
        if (msg.sender == question.asker) {
            question.askerPrice = price;
            question.askerPriceSet = true;
            question.askerRequiresFree = false;
        } else {
            question.answererPrice = price;
            question.answererPriceSet = true;
            question.answererRequiresFree = false;
        }
        emit PriceUpdated(questionId, msg.sender, price);
    }

    function setFreeAccess(uint256 questionId, bool requiresFree) external {
        Question storage question = _sealedQuestionForCoOwner(questionId);
        if (msg.sender == question.asker) {
            question.askerRequiresFree = requiresFree;
        } else {
            question.answererRequiresFree = requiresFree;
        }
        emit FreeAccessUpdated(questionId, msg.sender, requiresFree);
    }

    function effectivePrice(uint256 questionId) public view returns (uint256) {
        Question storage question = _existingQuestion(questionId);
        if (question.status != QuestionStatus.Sealed) return 0;
        if (
            question.askerRequiresFree ||
            question.answererRequiresFree ||
            !question.askerPriceSet ||
            !question.answererPriceSet
        ) return 0;

        // 先除后合并余数，在大额报价时避免 a + b 溢出。
        // Divide first and combine remainders to avoid overflow in a + b.
        return question.askerPrice / 2
            + question.answererPrice / 2
            + (question.askerPrice % 2 + question.answererPrice % 2) / 2;
    }

    function purchaseAccess(uint256 questionId) external payable {
        Question storage question = _existingQuestion(questionId);
        if (question.status != QuestionStatus.Sealed) revert QuestionNotOpen();

        address answerer = answers[question.acceptedAnswerId].author;
        if (msg.sender == question.asker || msg.sender == answerer) revert AccessAlreadyGranted();
        if (hasPurchasedAccess[questionId][msg.sender]) revert AccessAlreadyGranted();

        uint256 price = effectivePrice(questionId);
        if (price == 0) revert PriceIsFree();
        if (msg.value != price) revert InvalidPayment(price, msg.value);

        // 购买一次永久有效，收入由两位共同所有者各得一半。
        // A purchase grants permanent access and splits revenue between both co-owners.
        hasPurchasedAccess[questionId][msg.sender] = true;
        uint256 answererShare = msg.value / 2;
        pendingWithdrawals[answerer] += answererShare;
        pendingWithdrawals[question.asker] += msg.value - answererShare;

        emit AccessPurchased(questionId, msg.sender, msg.value);
    }

    function addDiscussionPost(uint256 questionId, string calldata content) external {
        Question storage question = _existingQuestion(questionId);
        if (question.status != QuestionStatus.Sealed) revert QuestionNotOpen();
        // 封存后仍可讨论：共同所有者、购买者或免费状态下的用户均可发言。
        // Discussion remains open to co-owners, buyers, and everyone while access is free.
        if (!_canAccess(question, msg.sender)) revert Unauthorized();
        if (bytes(content).length == 0) revert EmptyContent();
        if (bytes(content).length > MAX_CONTENT_BYTES) revert ContentTooLong();

        uint256 postId = discussionPosts[questionId].length + 1;
        discussionPosts[questionId].push(DiscussionPost({
            id: postId, 
            author: msg.sender,
            content: content,
            createdAt: block.timestamp
        }));
        emit DiscussionPostCreated(questionId, postId, msg.sender);
    }   

    function getQuestion(uint256 questionId) external view returns (Question memory) {
        Question storage question = _existingQuestion(questionId);
        if (!_canAccess(question, msg.sender)) revert Unauthorized();
        return question;
    }

    function getAnswers(uint256 questionId) external view returns (Answer[] memory result) {
        Question storage question = _existingQuestion(questionId);
        if (question.status == QuestionStatus.Open && !question.answersUnlocked) revert AnswersLocked();
        if (!_canAccess(question, msg.sender)) revert Unauthorized();

        uint256[] storage ids = questionAnswerIds[questionId];
        result = new Answer[](ids.length);
        for (uint256 i = 0; i < ids.length; i++) {
            result[i] = answers[ids[i]];
        }
    }

    function getDiscussionPosts(uint256 questionId) external view returns (DiscussionPost[] memory) {
        Question storage question = _existingQuestion(questionId);
        if (question.status != QuestionStatus.Sealed) revert QuestionNotOpen();
        if (!_canAccess(question, msg.sender)) revert Unauthorized();
        return discussionPosts[questionId];
    }

    function getQuestionSummary(uint256 questionId) external view returns (QuestionSummary memory summary) {
        Question storage question = _existingQuestion(questionId);
        summary.id = question.id;
        summary.asker = question.asker;
        summary.title = question.title;
        summary.bounty = question.bounty;
        summary.expiresAt = question.expiresAt;
        summary.renewalFee = question.renewalFee;
        summary.acceptedAnswerId = question.acceptedAnswerId;
        summary.answerCount = question.answerCount;
        summary.status = question.status;
        summary.accessPrice = effectivePrice(questionId);
    }

    function withdraw() external nonReentrant {
        uint256 amount = pendingWithdrawals[msg.sender];
        if (amount == 0) revert NothingToWithdraw();

        // Checks-Effects-Interactions：先清零，再执行外部转账。
        // Checks-Effects-Interactions: clear state before the external transfer.
        pendingWithdrawals[msg.sender] = 0;
        (bool success, ) = payable(msg.sender).call{value: amount}("");
        if (!success) revert TransferFailed();

        emit Withdrawal(msg.sender, amount);
    }

    function withdrawTreasury(address payable recipient, uint256 amount) external onlyOwner nonReentrant {
        if (recipient == address(0) || amount > treasuryBalance) revert InvalidConfiguration();
        treasuryBalance -= amount;
        (bool success, ) = recipient.call{value: amount}("");
        if (!success) revert TransferFailed();

        emit TreasuryWithdrawal(recipient, amount);
    }

    function _existingQuestion(uint256 questionId) private view returns (Question storage question) {
        question = questions[questionId];
        if (question.id == 0) revert QuestionNotFound();
    }

    function _activeQuestion(uint256 questionId) private view returns (Question storage question) {
        question = _existingQuestion(questionId);
        if (question.status != QuestionStatus.Open) revert QuestionNotOpen();
        if (block.timestamp > question.expiresAt) revert QuestionExpired();
    }

    function _requireAsker(Question storage question) private view {
        if (question.asker != msg.sender) revert Unauthorized();
    }

    function _sealedQuestionForCoOwner(uint256 questionId) private view returns (Question storage question) {
        question = _existingQuestion(questionId);
        if (question.status != QuestionStatus.Sealed) revert QuestionNotOpen();
        address answerer = answers[question.acceptedAnswerId].author;
        if (msg.sender != question.asker && msg.sender != answerer) revert Unauthorized();
    }

    function _canAccess(Question storage question, address account) private view returns (bool) {
        // Open 仅在有效期内公开；Sealed 按共同所有权和购买权限判断。
        // Open content is public until expiry; Sealed content follows joint-owner access rules.
        if (question.status == QuestionStatus.Withdrawn) return false;
        if (question.status == QuestionStatus.Open) return block.timestamp <= question.expiresAt;

        address answerer = answers[question.acceptedAnswerId].author;
        return account == question.asker
            || account == answerer
            || effectivePrice(question.id) == 0
            || hasPurchasedAccess[question.id][account];
    }

    function _validateQuestionText(string calldata title, string calldata content) private pure {
        if (bytes(title).length == 0) revert EmptyTitle();
        if (bytes(content).length == 0) revert EmptyContent();
        if (bytes(title).length > MAX_TITLE_BYTES) revert TitleTooLong();
        if (bytes(content).length > MAX_CONTENT_BYTES) revert ContentTooLong();
    }

    function _validateAnswerText(string calldata content, uint256 minimumBytes) private pure {
        uint256 length = bytes(content).length;
        if (length == 0) revert EmptyContent();
        if (length < minimumBytes) revert ContentTooShort();
        if (length > MAX_CONTENT_BYTES) revert ContentTooLong();
    }
}
