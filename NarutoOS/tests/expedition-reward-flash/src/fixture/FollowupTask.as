package fixture
{
    import narutoos.daily.IDailyTask;

    public final class FollowupTask implements IDailyTask
    {
        private var started:Function;
        public function FollowupTask(started:Function) { this.started = started; }
        public function get running():Boolean { return false; }
        public function start():void { started(); }
        public function cancel():void {}
    }
}
