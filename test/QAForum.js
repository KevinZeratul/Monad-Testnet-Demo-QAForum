import { expect } from "chai";
import { network } from "hardhat";
import { anyValue } from "@nomicfoundation/hardhat-ethers-chai-matchers/withArgs";

const { ethers, networkHelpers } = await network.create();
const loadFixture = (fixture) => networkHelpers.loadFixture(fixture);
const time = networkHelpers.time;

describe("QAForum", function () {
  const MINIMUM_BOUNTY = ethers.parseEther("0.01");
  const RENEWAL_FEE = ethers.parseEther("0.001");
  const SEVEN_DAYS = 7 * 24 * 60 * 60;
  const VALID_ANSWER = "This answer is deliberately longer than thirty bytes.";

  async function deployFixture() {
    const [owner, asker, answerer, buyer, outsider] = await ethers.getSigners();
    const forum = await ethers.deployContract("QAForum");
    return { forum, owner, asker, answerer, buyer, outsider };
  }

  async function createQuestion(forum, asker, bounty = MINIMUM_BOUNTY) {
    return forum.connect(asker).createQuestion("How does Monad work?", "Please explain the execution model.", {
      value: bounty,
    });
  }

  async function createAnsweredQuestion(forum, asker, answerer, bounty = MINIMUM_BOUNTY) {
    await createQuestion(forum, asker, bounty);
    await forum.connect(answerer).addAnswer(1, VALID_ANSWER);
  }

  async function createSealedQuestion(forum, asker, answerer, bounty = MINIMUM_BOUNTY) {
    await createAnsweredQuestion(forum, asker, answerer, bounty);
    const fee = bounty * 2_000n / 10_000n;
    await forum.connect(asker).unlockAnswers(1, { value: fee });
    await forum.connect(asker).acceptAnswer(1, 1);
  }

  it("escrows the bounty and snapshots the current protocol config", async function () {
    const { forum, asker } = await loadFixture(deployFixture);

    await expect(createQuestion(forum, asker))
      .to.emit(forum, "QuestionCreated")
      .withArgs(1, asker.address, MINIMUM_BOUNTY, anyValue);

    const question = await forum.connect(asker).getQuestion(1);
    expect(question.bounty).to.equal(MINIMUM_BOUNTY);
    expect(question.renewalFee).to.equal(RENEWAL_FEE);
    expect(question.reviewFeeBps).to.equal(2_000);
    expect(await ethers.provider.getBalance(forum.target)).to.equal(MINIMUM_BOUNTY);
  });

  it("lets only the admin update defaults and applies them only to new questions", async function () {
    const { forum, asker, outsider } = await loadFixture(deployFixture);
    await createQuestion(forum, asker);

    const newConfig = {
      minimumBounty: ethers.parseEther("0.02"),
      renewalFee: ethers.parseEther("0.002"),
      renewalDuration: 14 * 24 * 60 * 60,
      reviewFeeBps: 1_000,
      minimumAnswerBytes: 40,
    };
    await expect(forum.connect(outsider).setProtocolConfig(newConfig))
      .to.be.revertedWithCustomError(forum, "Unauthorized");
    await forum.setProtocolConfig(newConfig);

    await forum.connect(asker).createQuestion("A new question", "It uses the updated configuration.", {
      value: newConfig.minimumBounty,
    });
    expect((await forum.connect(asker).getQuestion(1)).reviewFeeBps).to.equal(2_000);
    expect((await forum.connect(asker).getQuestion(2)).reviewFeeBps).to.equal(1_000);
    expect((await forum.connect(asker).getQuestion(2)).renewalFee).to.equal(newConfig.renewalFee);
  });

  it("enforces one answer per address, minimum length, and editable answers", async function () {
    const { forum, asker, answerer } = await loadFixture(deployFixture);
    await createQuestion(forum, asker);

    await expect(forum.connect(answerer).addAnswer(1, "Too short"))
      .to.be.revertedWithCustomError(forum, "ContentTooShort");
    await forum.connect(answerer).addAnswer(1, VALID_ANSWER);
    await expect(forum.connect(answerer).addAnswer(1, `${VALID_ANSWER} again`))
      .to.be.revertedWithCustomError(forum, "AlreadyAnswered");

    const updated = "This updated answer is also longer than thirty bytes.";
    await forum.connect(answerer).updateAnswer(1, updated);
    await expect(forum.connect(asker).getAnswers(1))
      .to.be.revertedWithCustomError(forum, "AnswersLocked");

    const answerId = await forum.answerIdByAuthor(1, answerer.address);
    expect(answerId).to.equal(1);
  });

  it("does not let the asker create a candidate answer", async function () {
    const { forum, asker } = await loadFixture(deployFixture);
    await createQuestion(forum, asker);

    await expect(forum.connect(asker).addAnswer(1, VALID_ANSWER))
      .to.be.revertedWithCustomError(forum, "AskerCannotAnswer");
  });

  it("charges 20% once to unlock all answers", async function () {
    const { forum, asker, answerer } = await loadFixture(deployFixture);
    await createAnsweredQuestion(forum, asker, answerer);
    const fee = MINIMUM_BOUNTY * 20n / 100n;

    expect(await forum.reviewFee(1)).to.equal(fee);
    await expect(forum.connect(asker).unlockAnswers(1, { value: fee }))
      .to.emit(forum, "AnswersUnlocked")
      .withArgs(1, fee);
    expect(await forum.treasuryBalance()).to.equal(fee);
    expect(await forum.connect(asker).getAnswers(1)).to.have.lengthOf(1);

    await expect(forum.connect(asker).unlockAnswers(1, { value: fee }))
      .to.be.revertedWithCustomError(forum, "AccessAlreadyGranted");
  });

  it("expires content and answers, then restores access after renewal", async function () {
    const { forum, asker, answerer } = await loadFixture(deployFixture);
    await createQuestion(forum, asker);
    await time.increase(SEVEN_DAYS + 1);

    await expect(forum.connect(answerer).addAnswer(1, VALID_ANSWER))
      .to.be.revertedWithCustomError(forum, "QuestionExpired");
    await expect(forum.connect(asker).getQuestion(1))
      .to.be.revertedWithCustomError(forum, "Unauthorized");

    await forum.connect(asker).renewQuestion(1, { value: RENEWAL_FEE });
    expect((await forum.connect(asker).getQuestion(1)).id).to.equal(1);
    expect(await forum.treasuryBalance()).to.equal(RENEWAL_FEE);
  });

  it("refunds only the bounty when the asker withdraws", async function () {
    const { forum, asker } = await loadFixture(deployFixture);
    await createQuestion(forum, asker);
    await forum.connect(asker).renewQuestion(1, { value: RENEWAL_FEE });

    await forum.connect(asker).withdrawQuestion(1);
    expect(await forum.pendingWithdrawals(asker.address)).to.equal(MINIMUM_BOUNTY);
    expect(await forum.treasuryBalance()).to.equal(RENEWAL_FEE);
    await expect(forum.connect(asker).getQuestion(1))
      .to.be.revertedWithCustomError(forum, "Unauthorized");

    await expect(forum.connect(asker).withdraw())
      .to.changeEtherBalances(ethers, [forum, asker], [-MINIMUM_BOUNTY, MINIMUM_BOUNTY]);
    expect(await forum.pendingWithdrawals(asker.address)).to.equal(0);
  });

  it("seals an accepted answer and credits the bounty to its author", async function () {
    const { forum, asker, answerer } = await loadFixture(deployFixture);
    await createAnsweredQuestion(forum, asker, answerer);

    await expect(forum.connect(asker).acceptAnswer(1, 1))
      .to.be.revertedWithCustomError(forum, "AnswersLocked");
    await forum.connect(asker).unlockAnswers(1, { value: await forum.reviewFee(1) });
    await expect(forum.connect(asker).acceptAnswer(1, 1))
      .to.emit(forum, "AnswerAccepted")
      .withArgs(1, 1, answerer.address);

    expect(await forum.pendingWithdrawals(answerer.address)).to.equal(MINIMUM_BOUNTY);
    expect((await forum.connect(answerer).getQuestion(1)).status).to.equal(1);
  });

  it("averages both quotes, supports free overrides, and splits access revenue", async function () {
    const { forum, asker, answerer, buyer } = await loadFixture(deployFixture);
    await createSealedQuestion(forum, asker, answerer);
    const askerQuote = ethers.parseEther("0.02");
    const answererQuote = ethers.parseEther("0.04");
    const average = ethers.parseEther("0.03");

    expect(await forum.effectivePrice(1)).to.equal(0);
    await forum.connect(asker).setPrice(1, askerQuote);
    expect(await forum.effectivePrice(1)).to.equal(0);
    await forum.connect(answerer).setPrice(1, answererQuote);
    expect(await forum.effectivePrice(1)).to.equal(average);

    await forum.connect(asker).setFreeAccess(1, true);
    expect(await forum.effectivePrice(1)).to.equal(0);
    await forum.connect(asker).setFreeAccess(1, false);

    await forum.connect(buyer).purchaseAccess(1, { value: average });
    expect(await forum.hasPurchasedAccess(1, buyer.address)).to.equal(true);
    expect(await forum.pendingWithdrawals(asker.address)).to.equal(average / 2n);
    expect(await forum.pendingWithdrawals(answerer.address)).to.equal(MINIMUM_BOUNTY + average / 2n);
  });

  it("allows post-acceptance discussion only when the caller has access", async function () {
    const { forum, asker, answerer, buyer, outsider } = await loadFixture(deployFixture);
    await createSealedQuestion(forum, asker, answerer);
    await forum.connect(asker).setPrice(1, ethers.parseEther("0.02"));
    await forum.connect(answerer).setPrice(1, ethers.parseEther("0.04"));

    await expect(forum.connect(outsider).addDiscussionPost(1, "I should not have access yet."))
      .to.be.revertedWithCustomError(forum, "Unauthorized");
    await forum.connect(buyer).purchaseAccess(1, { value: ethers.parseEther("0.03") });
    await forum.connect(buyer).addDiscussionPost(1, "A follow-up from a paid participant.");
    expect(await forum.connect(buyer).getDiscussionPosts(1)).to.have.lengthOf(1);

    await forum.connect(asker).setFreeAccess(1, true);
    await forum.connect(outsider).addDiscussionPost(1, "The discussion is free now.");
    expect(await forum.connect(outsider).getDiscussionPosts(1)).to.have.lengthOf(2);
  });

  it("keeps the accepted answer unique while allowing unlimited discussion posts", async function () {
    const { forum, asker, answerer, buyer } = await loadFixture(deployFixture);
    await createSealedQuestion(forum, asker, answerer);
    await forum.connect(asker).setFreeAccess(1, true);

    await forum.connect(asker).addDiscussionPost(1, "Asker follow-up one.");
    await forum.connect(asker).addDiscussionPost(1, "Asker follow-up two.");
    await forum.connect(answerer).addDiscussionPost(1, "Answerer follow-up one.");
    await forum.connect(answerer).addDiscussionPost(1, "Answerer follow-up two.");
    await forum.connect(buyer).addDiscussionPost(1, "Community follow-up one.");
    await forum.connect(buyer).addDiscussionPost(1, "Community follow-up two.");

    await expect(forum.connect(asker).addAnswer(1, VALID_ANSWER))
      .to.be.revertedWithCustomError(forum, "QuestionNotOpen");
    expect(await forum.connect(asker).getDiscussionPosts(1)).to.have.lengthOf(6);
    expect((await forum.getQuestion(1)).acceptedAnswerId).to.equal(1);
  });
});
